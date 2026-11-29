import BrailsService from '@/app/Brails/BrailsService';
import HoneyCoinService from '@/app/HoneyCoin/HoneyCoinService';
import SafeHavenService from '@/app/NigeriaBanks/SafeHaven/SafeHavenService';
import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import { queues } from '@/background-processing/queues';
import { QueueNames } from '@/background-processing/types';
import env from '@/constants/env';
import { fetchPaydKesBalance } from '@/fx/payd/balance';
import {
    COMMON_REQUEST_VERSION,
    managedPalmPayRuntime,
    PALMPAY_MERCHANT_ID,
} from '@/fx/palmpay/integration';
import { makePalmPayMerchantBalanceProgram } from '@/fx/palmpay/programs/merchant-balance';
import { formatNumberAsCurrency, prettifyNumber } from '@/resources/utils/currency';
import { ConnectionOptions, Worker } from 'bullmq';
import FeatureFlagService from '@/app/FeatureFlag/FeatureFlagService';
import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import { autoRequeueParkedFromHourlyProviders } from '@/fx/fiat-payout/low-liquidity/integration';
import { nombaClient } from '@/fx/nomba/client';
import { checkProviderLowLiquidity, ProviderPriority, ProviderThreshold } from './liquidity-utils';

interface LiquidityProvider {
    name: string;
    featureFlag?: FeatureFlagKey;
    defaultThreshold: ProviderThreshold;
    /** false = shown in the report but never counted as low/failed for alerting. */
    alerts?: boolean;
    getBalance: () => Promise<
        | number
        | {
              ngnBalance?: number;
              usdBalance?: number;
              ghsBalance?: number;
              ugxBalance?: number;
              rwfBalance?: number;
              xofBalance?: number;
              usdtBalance?: number;
              usdcBalance?: number;
              balance?: number;
          }
    >;
}

const LIQUIDITY_PROVIDERS: LiquidityProvider[] = [
    {
        name: 'PalmPay',
        featureFlag: FeatureFlagKey.PALMPAY_BANK,
        // Secondary NGN rail: shown in the report, never triggers an alert.
        alerts: false,
        defaultThreshold: { ngnThreshold: 1_000_000, priority: 'hot' },
        getBalance: () =>
            managedPalmPayRuntime.runPromise(
                makePalmPayMerchantBalanceProgram({
                    palmPayMerchantId: PALMPAY_MERCHANT_ID,
                    palmPayRequestVersion: COMMON_REQUEST_VERSION,
                    countryCode: 'NG',
                })
            ),
    },
    {
        name: 'SafeHaven MFB',
        featureFlag: FeatureFlagKey.SAFEHAVEN_BANK,
        defaultThreshold: { ngnThreshold: 1_000_000, priority: 'hot' },
        getBalance: () => SafeHavenService.getSafeHavenAccountBalance(),
    },
    {
        name: 'Nomba',
        featureFlag: FeatureFlagKey.NOMBA_PAYOUTS,
        defaultThreshold: { ngnThreshold: 1_000_000, priority: 'hot' },
        getBalance: () => nombaClient.balance(),
    },
    {
        name: 'Brails',
        defaultThreshold: {
            // Only USD alerts ($30). KES/UGX/RWF balances are still read (Ops tracking,
            // parked-payout re-queue cover) but have no threshold, so they never alert.
            usdThreshold: 30,
            priority: 'hot',
        },
        getBalance: async () => {
            const balances = await BrailsService.getBalances();
            return {
                usdBalance: balances.USD,
                balance: balances.KES,
                ugxBalance: balances.UGX,
                rwfBalance: balances.RWF,
            };
        },
    },
    {
        name: 'HoneyCoin',
        featureFlag: FeatureFlagKey.HONEYCOIN_OFFRAMP,
        // Only USDT/USDC are tracked; full balances still feed parked-payout re-queue cover.
        defaultThreshold: {
            usdtThreshold: 100,
            usdcThreshold: 100,
            priority: 'hot',
        },
        getBalance: () => HoneyCoinService.getHoneyCoinAccountBalance(),
    },
    {
        name: 'Payd',
        featureFlag: FeatureFlagKey.PAYD_KES,
        // Not shown or alerted; balance still read for parked KES payout re-queue cover.
        alerts: false,
        defaultThreshold: { priority: 'hot' },
        getBalance: async () => {
            const kesBalance = (await fetchPaydKesBalance()).balance;
            return { balance: kesBalance, ghsBalance: 0 };
        },
    },
];

export const prepareLiquidityReportQueue = async () => {
    return await queues.hourlyLiquidityReport.upsertJobScheduler(
        'hourly-liquidity-report',
        {
            pattern: '0 * * * *',
        },
        {
            name: 'hourly-liquidity-report',
        }
    );
};

export const fetchLiquidityProvidersWithStatus = async () =>
    Promise.all(
        LIQUIDITY_PROVIDERS.map(async (provider) => {
            const isEnabled = provider.featureFlag
                ? await FeatureFlagService.isFeatureEnabled(provider.featureFlag)
                : true;

            const priority: ProviderPriority = isEnabled
                ? provider.defaultThreshold.priority
                : 'cold';

            try {
                const balance = await provider.getBalance();
                return {
                    ...provider,
                    priority,
                    isEnabled,
                    balance,
                    status: 'fulfilled' as const,
                };
            } catch (error) {
                return {
                    ...provider,
                    priority,
                    isEnabled,
                    balance: null,
                    status: 'rejected' as const,
                    error,
                };
            }
        })
    );

const handleHourlyLiquidityReport = async () => {
    const providersWithStatus = await fetchLiquidityProvidersWithStatus();

    await autoRequeueParkedFromHourlyProviders(providersWithStatus, 'hourly_liquidity').catch(
        (error) => console.error('Low-liquidity auto re-queue failed', error)
    );

    const hotProviders = providersWithStatus.filter((p) => p.priority === 'hot');
    const warmProviders = providersWithStatus.filter((p) => p.priority === 'warm');

    const lowLiquidityProviders: string[] = [];
    const failedProviders: string[] = [];

    for (const provider of providersWithStatus) {
        if (provider.alerts === false) continue;

        if (provider.status === 'rejected') {
            failedProviders.push(provider.name);
            continue;
        }

        if (provider.priority === 'cold') continue;

        const { balance, defaultThreshold } = provider;
        const isLowLiquidity = checkProviderLowLiquidity(balance, defaultThreshold);

        if (isLowLiquidity) {
            lowLiquidityProviders.push(provider.name);
        }
    }

    const hotProvidersWithLowLiquidity = hotProviders.filter(
        (p) => lowLiquidityProviders.includes(p.name) || failedProviders.includes(p.name)
    );

    const shouldSendAlert =
        hotProvidersWithLowLiquidity.length > 0 ||
        (hotProviders.length === 0 &&
            warmProviders.some(
                (p) => lowLiquidityProviders.includes(p.name) || failedProviders.includes(p.name)
            ));

    if (!shouldSendAlert) {
        return;
    }

    const alertMessage = buildLowLiquidityAlert(
        providersWithStatus,
        lowLiquidityProviders,
        failedProviders
    );

    await sendTechnicalIssueAlert(alertMessage, env.WA_PHONE_NUMBER_ID);
};

type LiquidityProviderWithStatus = LiquidityProvider & {
    priority: 'hot' | 'warm' | 'cold';
    balance:
        | number
        | {
              ngnBalance?: number;
              usdBalance?: number;
              ghsBalance?: number;
              ugxBalance?: number;
              rwfBalance?: number;
              xofBalance?: number;
              usdtBalance?: number;
              usdcBalance?: number;
              balance?: number;
          }
        | null;
};

export const buildLowLiquidityAlert = (
    providers: Array<LiquidityProviderWithStatus>,
    lowLiquidityProviders: string[],
    failedProviders: string[]
): string => {
    const hotProviders = providers.filter((p) => p.priority === 'hot');
    const urgencyLevel = hotProviders.some(
        (p) => lowLiquidityProviders.includes(p.name) || failedProviders.includes(p.name)
    )
        ? '🚨 URGENT'
        : '⚠️ WARNING';

    const messageLines = [
        `${urgencyLevel} *LOW LIQUIDITY ALERT*`,
        `📊 Generated at: ${new Date().toLocaleString('en-US', { timeZone: 'UTC' })} UTC`,
        '',
    ];

    const ngnProviders = providers.filter((p) => p.defaultThreshold.ngnThreshold);
    const usdProviders = providers.filter((p) => p.defaultThreshold.usdThreshold);
    const kesProviders = providers.filter((p) => p.defaultThreshold.kesThreshold);
    const ghsProviders = providers.filter((p) => p.defaultThreshold.ghsThreshold);

    if (ngnProviders.length > 0) {
        messageLines.push('🇳🇬 *Nigerian Naira (NGN)*');
        for (const provider of ngnProviders) {
            const status = getProviderStatusLine(provider, failedProviders, 'NGN');
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    if (usdProviders.length > 0) {
        messageLines.push('💵 *US Dollar (USD)*');
        for (const provider of usdProviders) {
            const balance =
                typeof provider.balance === 'object' && provider.balance !== null
                    ? (provider.balance.usdBalance ?? 0)
                    : 0;
            const status = getProviderStatusLine(provider, failedProviders, 'USD', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    if (kesProviders.length > 0) {
        messageLines.push('🇰🇪 *Kenyan Shilling (KES)*');
        for (const provider of kesProviders) {
            const balance =
                (
                    provider as {
                        balance: {
                            balance?: number;
                        };
                    }
                ).balance?.balance ?? 0;
            const status = getProviderStatusLine(provider, failedProviders, 'KES', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    if (ghsProviders.length > 0) {
        messageLines.push('🇬🇭 *Ghanaian Cedi (GHS)*');
        for (const provider of ghsProviders) {
            const balance =
                (
                    provider as {
                        balance: {
                            ghsBalance?: number;
                        };
                    }
                ).balance?.ghsBalance ?? 0;
            const status = getProviderStatusLine(provider, failedProviders, 'GHS', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    const ugxProviders = providers.filter((p) => p.defaultThreshold.ugxThreshold);

    if (ugxProviders.length > 0) {
        messageLines.push('🇺🇬 *Ugandan Shilling (UGX)*');
        for (const provider of ugxProviders) {
            const balance =
                (
                    provider as {
                        balance: {
                            ugxBalance?: number;
                        };
                    }
                ).balance?.ugxBalance ?? 0;
            const status = getProviderStatusLine(provider, failedProviders, 'UGX', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    const rwfProviders = providers.filter((p) => p.defaultThreshold.rwfThreshold);

    if (rwfProviders.length > 0) {
        messageLines.push('🇷🇼 *Rwandan Franc (RWF)*');
        for (const provider of rwfProviders) {
            const balance =
                typeof provider.balance === 'object' && provider.balance !== null
                    ? (provider.balance.rwfBalance ?? 0)
                    : 0;
            const status = getProviderStatusLine(provider, failedProviders, 'RWF', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    const xofProviders = providers.filter((p) => p.defaultThreshold.xofThreshold);

    if (xofProviders.length > 0) {
        messageLines.push('🌍 *West African CFA Franc (XOF)*');
        for (const provider of xofProviders) {
            const balance =
                typeof provider.balance === 'object' && provider.balance !== null
                    ? (provider.balance.xofBalance ?? 0)
                    : 0;
            const status = getProviderStatusLine(provider, failedProviders, 'XOF', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    const usdtProviders = providers.filter((p) => p.defaultThreshold.usdtThreshold);

    if (usdtProviders.length > 0) {
        messageLines.push('💵 *Tether (USDT)*');
        for (const provider of usdtProviders) {
            const balance =
                typeof provider.balance === 'object' && provider.balance !== null
                    ? (provider.balance.usdtBalance ?? 0)
                    : 0;
            const status = getProviderStatusLine(provider, failedProviders, 'USDT', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    const usdcProviders = providers.filter((p) => p.defaultThreshold.usdcThreshold);

    if (usdcProviders.length > 0) {
        messageLines.push('💵 *USD Coin (USDC)*');
        for (const provider of usdcProviders) {
            const balance =
                typeof provider.balance === 'object' && provider.balance !== null
                    ? (provider.balance.usdcBalance ?? 0)
                    : 0;
            const status = getProviderStatusLine(provider, failedProviders, 'USDC', balance);
            messageLines.push(`• ${status}`);
        }
        messageLines.push('');
    }

    messageLines.push('📊 *ALERT SUMMARY*');
    messageLines.push(`• Low Liquidity: ${lowLiquidityProviders.length} provider(s)`);
    if (failedProviders.length > 0) {
        messageLines.push(`• Failed Services: ${failedProviders.join(', ')}`);
    }
    if (lowLiquidityProviders.length > 0) {
        messageLines.push(`• Low Liquidity Services: ${lowLiquidityProviders.join(', ')}`);
    }

    const hotProvidersAffected = hotProviders.filter(
        (p) => lowLiquidityProviders.includes(p.name) || failedProviders.includes(p.name)
    );
    if (hotProvidersAffected.length > 0) {
        messageLines.push(
            `• 🔥 Hot Providers Affected: ${hotProvidersAffected.map((p) => p.name).join(', ')}`
        );
    }

    return messageLines.join('\n');
};

/**
 * Intl currency formatting throws RangeError for non-ISO 4217 codes (USDT, USDC, ...).
 * Stablecoins render as plain "1,234.56 USDT"; any other formatting failure falls back the same way.
 */
const NON_ISO_CURRENCIES = new Set(['USDT', 'USDC']);

export const formatLiquidityAmount = (amount: number, currency: string): string => {
    if (NON_ISO_CURRENCIES.has(currency.toUpperCase())) {
        return `${prettifyNumber(amount)} ${currency}`;
    }
    try {
        return formatNumberAsCurrency(amount, currency);
    } catch {
        return `${prettifyNumber(amount)} ${currency}`;
    }
};

const getProviderStatusLine = (
    provider: LiquidityProviderWithStatus,
    failedProviders: string[],
    currency: string,
    balance?: number
): string => {
    // For providers with object response (e.g., HoneyCoin), the balance argument is provided
    // In other cases, provider.balance is used, which is expected to be a number
    const actualBalance = balance !== undefined ? balance : ((provider.balance as number) ?? 0);
    const priorityIcon =
        provider.priority === 'hot' ? '🔥' : provider.priority === 'warm' ? '🔸' : '❄️';

    if (
        failedProviders.includes(provider.name) ||
        (provider.alerts === false && provider.balance === null)
    ) {
        return `${provider.name} ${priorityIcon}: ❌ Failed to fetch`;
    }

    const formattedBalance = formatLiquidityAmount(actualBalance, currency);
    const threshold = getThresholdForCurrency(provider.defaultThreshold, currency);
    const isLow = provider.alerts !== false && threshold !== undefined && actualBalance < threshold;

    if (isLow && threshold) {
        return `${provider.name} ${priorityIcon}: ${formattedBalance} ⚠️ (Threshold: ${formatLiquidityAmount(threshold, currency)})`;
    }

    return `${provider.name} ${priorityIcon}: ${formattedBalance}`;
};

const getThresholdForCurrency = (
    threshold: ProviderThreshold,
    currency: string
): number | undefined => {
    switch (currency) {
        case 'NGN':
            return threshold.ngnThreshold;
        case 'USD':
            return threshold.usdThreshold;
        case 'KES':
            return threshold.kesThreshold;
        case 'GHS':
            return threshold.ghsThreshold;
        case 'UGX':
            return threshold.ugxThreshold;
        case 'RWF':
            return threshold.rwfThreshold;
        case 'XOF':
            return threshold.xofThreshold;
        case 'USDT':
            return threshold.usdtThreshold;
        case 'USDC':
            return threshold.usdcThreshold;
        default:
            return undefined;
    }
};

export const createHourlyLiquidityReportWorker = (connection: ConnectionOptions) => {
    return new Worker(
        QueueNames.hourlyLiquidityReport,
        async () => {
            await handleHourlyLiquidityReport();
        },
        {
            connection,
        }
    );
};
