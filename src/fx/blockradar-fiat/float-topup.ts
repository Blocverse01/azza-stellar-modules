import Decimal from 'decimal.js';
import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import FeatureFlagService from '@/app/FeatureFlag/FeatureFlagService';
import {
    getBlockradarAssetId,
    hasBlockradarAssetId,
} from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import {
    getMasterWalletClient,
    masterWalletApiConfig,
} from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import {
    BlockradarMasterWalletApiClientError,
    isGaslessSwapUnavailableError,
    isRejectedBeforeProcessing,
} from '@/app/Blockradar/errors';
import type BlockradarMasterWalletApiClient from '@/app/Blockradar/BlockradarMasterWalletApiClient';
import { classifyBlockradarTransactionStatus } from '@/app/Blockradar/schema';
import env from '@/constants/env';
import { logSync } from '@/resources/logger/logtail';
import { delay as defaultDelay } from '@/resources/utils/delay';
import { clipDecimal } from '@/resources/utils/transformers';
import {
    type AllSupportedBlockchains,
    normalizeBlockchainInput,
} from '@/resources/web3/core/blockchains';
import { peekPlatformAddressId } from '@/runtime/platform-wallets';
import { alertFloatTopUpFailed, alertFloatTopUpInProgress } from './float-alerts';

export const FLOAT_TOPUP_FEATURE_FLAG = FeatureFlagKey.BLOCKRADAR_OFFRAMP_FLOAT_TOPUP;
export const FLOAT_TOPUP_USER_COPY = '⏳ This payout may take a few extra minutes. Hang tight 💨';

export const DEFAULT_FLOAT_TOPUP_BUFFER_USDC = 1;
export const DEFAULT_FLOAT_TOPUP_TIMEOUT_MS = 20 * 60 * 1000;
export const DEFAULT_FLOAT_TOPUP_POLL_MS = 5_000;
const EXECUTE_BUFFER_MS = 2 * 60 * 1000;

const BASE = 'Base' as const;
const PAYOUT_ASSET = 'USDC' as const;

/**
 * Source chains Blockradar's own swap engine can quote to Base USDC.
 * Lisk is dropped (empty master wallet). Base needs no swap — short Base
 * float still refuses at quote. Missing hot-wallet id or asset id at runtime
 * also falls back to that refuse-if-short behaviour.
 */
export const FLOAT_TOPUP_SOURCE_NETWORKS = [
    'Ethereum',
    'Polygon',
    'Arbitrum',
    'Optimism',
    'Bep20',
    'Celo',
    'Solana',
    'Tron',
    'Stellar',
    'AssetChain',
    'Arc',
] as const satisfies readonly AllSupportedBlockchains[];

type FloatTopUpSourceNetwork = (typeof FLOAT_TOPUP_SOURCE_NETWORKS)[number];

const SOURCE_STABLE_ASSET_ID: Record<
    FloatTopUpSourceNetwork,
    Partial<Record<'USDC' | 'USDT', string>>
> = {
    Ethereum: { USDC: 'usdc-eth', USDT: 'usdt-eth' },
    Polygon: { USDC: 'usdc-polygon', USDT: 'usdt-polygon' },
    Arbitrum: { USDC: 'usdc-arbitrum', USDT: 'usdt-arbitrum' },
    Optimism: { USDC: 'usdc-optimism', USDT: 'usdt-optimism' },
    Bep20: { USDC: 'usdc-bep20', USDT: 'usdt-bep20' },
    Celo: { USDC: 'usdc-celo', USDT: 'usdt-celo' },
    Solana: { USDC: 'usdc-solana', USDT: 'usdt-solana' },
    Tron: { USDT: 'usdt-tron' },
    Stellar: { USDC: 'usdc-stellar' },
    AssetChain: { USDC: 'usdc-asset-chain', USDT: 'usdt-asset-chain' },
    Arc: { USDC: 'usdc-arc' },
};

export type FloatTopUpConfig = {
    bufferUsdc: number;
    timeoutMs: number;
    pollMs: number;
};

export type SwapRecord = {
    id?: string;
    status?: string;
    confirmed?: boolean;
    reference?: string | null;
};

export type FloatTopUpMetadata = {
    reference: string;
    startedAt: string;
    sourceNetwork: AllSupportedBlockchains;
    sourceAsset: string;
    amount: string;
    baseUsdcAtStart?: string;
    swapId?: string;
    status: 'pending' | 'confirmed' | 'failed';
};

export type QuoteFloatAssessment =
    | { kind: 'not_needed' }
    | { kind: 'needed'; shortfall: string }
    | { kind: 'unsupported' };

export type FloatTopUpOutcome =
    | { kind: 'not_needed' }
    | { kind: 'confirmed'; reference: string; swapId: string }
    | { kind: 'failed'; reference: string; reason: string; refundable: true }
    | { kind: 'uncertain'; reference: string; reason: string; refundable: false };

export const canExecutePayout = (
    outcome: FloatTopUpOutcome
): outcome is { kind: 'not_needed' } | { kind: 'confirmed'; reference: string; swapId: string } =>
    outcome.kind === 'not_needed' || outcome.kind === 'confirmed';

export const canRefundAfterFloatTopUp = (outcome: FloatTopUpOutcome): boolean =>
    outcome.kind === 'failed' && outcome.refundable === true;

export const FLOAT_TOPUP_FAILURE_CODE = 'BLOCKRADAR_FLOAT_TOPUP_FAILED';
export type FloatTopUpGasMode = 'gasless' | 'standard';

const quoteFailureLogFields = (error: unknown): Record<string, unknown> => {
    if (error instanceof BlockradarMasterWalletApiClientError) {
        return {
            error: error.message,
            statusCode: error.statusCode,
            responseBody: error.rawJsonResponse,
        };
    }
    return { error: error instanceof Error ? error.message : String(error) };
};

export const canStartFloatSwap = (existing: SwapRecord | null): boolean => existing == null;

export const referenceForFloatTopUp = (transactionId: string): string =>
    `azza-brf-float-${transactionId}`;

export function loadFloatTopUpConfig(
    source: {
        BLOCKRADAR_FLOAT_TOPUP_BUFFER_USDC?: number;
        BLOCKRADAR_FLOAT_TOPUP_TIMEOUT_MS?: number;
        BLOCKRADAR_FLOAT_TOPUP_POLL_MS?: number;
    } = env
): FloatTopUpConfig {
    return {
        bufferUsdc: source.BLOCKRADAR_FLOAT_TOPUP_BUFFER_USDC ?? DEFAULT_FLOAT_TOPUP_BUFFER_USDC,
        timeoutMs: source.BLOCKRADAR_FLOAT_TOPUP_TIMEOUT_MS ?? DEFAULT_FLOAT_TOPUP_TIMEOUT_MS,
        pollMs: source.BLOCKRADAR_FLOAT_TOPUP_POLL_MS ?? DEFAULT_FLOAT_TOPUP_POLL_MS,
    };
}

export const floatTopUpExecutorTimeoutMs = (config: FloatTopUpConfig = loadFloatTopUpConfig()) =>
    config.timeoutMs + EXECUTE_BUFFER_MS;

export const isFloatTopUpSourceNetwork = (
    network: AllSupportedBlockchains
): network is FloatTopUpSourceNetwork =>
    (FLOAT_TOPUP_SOURCE_NETWORKS as readonly string[]).includes(network);

export function sourceStableAssetId(
    token: string,
    network: AllSupportedBlockchains
): string | null {
    if (!isFloatTopUpSourceNetwork(network)) return null;
    const symbol = token.trim().toUpperCase();
    if (symbol !== 'USDC' && symbol !== 'USDT') return null;
    return SOURCE_STABLE_ASSET_ID[network][symbol] ?? null;
}

export function isFloatTopUpSourceSupported(
    token: string,
    network: AllSupportedBlockchains
): boolean {
    if (network === BASE) return false;
    if (!isFloatTopUpSourceNetwork(network)) return false;
    if (network === 'Stellar' && env.WEB3_ENVIRONMENT !== 'mainnet') return false;
    if (!masterWalletApiConfig[network]?.masterWalletId?.trim()) return false;
    if (!peekPlatformAddressId('offramp-hot-wallet', network).trim()) return false;
    const assetId = sourceStableAssetId(token, network);
    return !!assetId && hasBlockradarAssetId(assetId) && hasBlockradarAssetId('usdc-base');
}

export async function isFloatTopUpEnabled(
    isEnabled: () => Promise<boolean> = () =>
        FeatureFlagService.isFeatureEnabled(FLOAT_TOPUP_FEATURE_FLAG)
): Promise<boolean> {
    try {
        return await isEnabled();
    } catch {
        return false;
    }
}

export function neededBaseUsdc(debitAmount: string | number, bufferUsdc: number): Decimal {
    const debit = new Decimal(debitAmount);
    const buffer = new Decimal(bufferUsdc);
    if (!debit.isFinite() || debit.lte(0)) {
        throw new Error(`Invalid debit amount: ${debitAmount}`);
    }
    return debit.plus(buffer.isFinite() && buffer.gte(0) ? buffer : 0);
}

export function shortfallUsdc(
    baseBalance: string | number,
    debitAmount: string | number,
    bufferUsdc: number
): Decimal {
    const balance = new Decimal(baseBalance);
    if (!balance.isFinite() || balance.lt(0)) {
        throw new Error(`Invalid Base USDC balance: ${baseBalance}`);
    }
    const gap = neededBaseUsdc(debitAmount, bufferUsdc).minus(balance);
    return gap.gt(0) ? gap : new Decimal(0);
}

export function payoutSwapAmountUsdc(debitAmount: string | number): string {
    const debit = new Decimal(debitAmount);
    if (!debit.isFinite() || debit.lte(0)) {
        throw new Error(`Invalid debit amount: ${debitAmount}`);
    }
    return clipDecimal(Number(debit.toFixed(8)), 8).toString(10);
}

export function sourceHasFullSwapAmount(
    sourceBalance: string | number,
    swapAmount: string | number
): boolean {
    const balance = new Decimal(sourceBalance);
    const amount = new Decimal(swapAmount);
    if (!balance.isFinite() || balance.lt(0)) {
        throw new Error(`Invalid source balance: ${sourceBalance}`);
    }
    if (!amount.isFinite() || amount.lte(0)) {
        throw new Error(`Invalid swap amount: ${swapAmount}`);
    }
    return balance.gte(amount);
}

/** The swapped amount arrived — not merely that Base can already cover the debit. */
export function baseReceivedFullSwap(
    currentBaseUsdc: string | number,
    swapAmount: string | number,
    baseUsdcAtStart?: string | number | null
): boolean {
    const current = new Decimal(currentBaseUsdc);
    const amount = new Decimal(swapAmount);
    if (!current.isFinite() || current.lt(0)) {
        throw new Error(`Invalid Base USDC balance: ${currentBaseUsdc}`);
    }
    if (!amount.isFinite() || amount.lte(0)) {
        throw new Error(`Invalid swap amount: ${swapAmount}`);
    }
    if (baseUsdcAtStart == null || baseUsdcAtStart === '') {
        return current.gte(amount);
    }
    const start = new Decimal(baseUsdcAtStart);
    if (!start.isFinite() || start.lt(0)) {
        throw new Error(`Invalid Base USDC balance: ${baseUsdcAtStart}`);
    }
    return current.minus(start).gte(amount);
}

export type FloatTopUpSwapClient = Pick<
    BlockradarMasterWalletApiClient,
    | 'getSwapQuote'
    | 'executeAddressSwapTransaction'
    | 'getSwapByReference'
    | 'getAddress'
    | 'getBalance'
>;

export type FloatTopUpDeps = {
    isFeatureEnabled: () => Promise<boolean>;
    readBaseUsdc: () => Promise<string>;
    readSourceBalance: (params: {
        sourceNetwork: AllSupportedBlockchains;
        sourceAddressId: string;
        fromAssetId: string;
    }) => Promise<string>;
    getBaseRecipientAddress: () => Promise<string>;
    getSwapByReference: (
        network: AllSupportedBlockchains,
        reference: string
    ) => Promise<SwapRecord | null>;
    quoteSwap: (params: {
        sourceNetwork: AllSupportedBlockchains;
        sourceAddressId: string;
        fromAssetId: string;
        toAssetId: string;
        amount: string;
        recipientAddress: string;
        gasMode: FloatTopUpGasMode;
    }) => Promise<unknown>;
    executeSwap: (params: {
        sourceNetwork: AllSupportedBlockchains;
        sourceAddressId: string;
        fromAssetId: string;
        toAssetId: string;
        amount: string;
        recipientAddress: string;
        reference: string;
        metadata: Record<string, unknown>;
        gasMode: FloatTopUpGasMode;
    }) => Promise<SwapRecord>;
    sendInProgressAlert: typeof alertFloatTopUpInProgress;
    sendFailedAlert: typeof alertFloatTopUpFailed;
    nowMs: () => number;
    delay: (ms: number) => Promise<void>;
    config: FloatTopUpConfig;
};

const sourceClient = (network: AllSupportedBlockchains): FloatTopUpSwapClient =>
    getMasterWalletClient(network);

export async function readBaseOfframpUsdcBalance(): Promise<string> {
    const addressId = peekPlatformAddressId('offramp-hot-wallet', BASE).trim();
    if (!addressId) {
        throw new Error('Offramp hot wallet address id is not configured for Base');
    }
    const client = getMasterWalletClient(BASE);
    const assetId = getBlockradarAssetId('usdc-base');
    const balance = await client.getBalance(addressId, assetId, { bypassCache: true });
    return balance.balance;
}

const productionDeps = (): FloatTopUpDeps => {
    const config = loadFloatTopUpConfig();
    return {
        isFeatureEnabled: () =>
            FeatureFlagService.isFeatureEnabled(FLOAT_TOPUP_FEATURE_FLAG).catch(() => false),
        readBaseUsdc: readBaseOfframpUsdcBalance,
        readSourceBalance: async ({ sourceNetwork, sourceAddressId, fromAssetId }) => {
            const balance = await sourceClient(sourceNetwork).getBalance(
                sourceAddressId,
                fromAssetId,
                { bypassCache: true }
            );
            return balance.balance;
        },
        getBaseRecipientAddress: async () => {
            const addressId = peekPlatformAddressId('offramp-hot-wallet', BASE).trim();
            if (!addressId) {
                throw new Error('Offramp hot wallet address id is not configured for Base');
            }
            const address = await getMasterWalletClient(BASE).getAddress(addressId);
            return address.address;
        },
        getSwapByReference: async (network, reference) =>
            sourceClient(network).getSwapByReference(reference),
        quoteSwap: async (params) =>
            sourceClient(params.sourceNetwork).getSwapQuote(params.sourceAddressId, {
                fromAssetId: params.fromAssetId,
                toAssetId: params.toAssetId,
                amount: params.amount,
                amountSide: 'target',
                order: 'RECOMMENDED',
                gasMode: params.gasMode,
                recipientAddress: params.recipientAddress,
            }),
        executeSwap: async (params) =>
            sourceClient(params.sourceNetwork).executeAddressSwapTransaction(
                params.sourceAddressId,
                {
                    fromAssetId: params.fromAssetId,
                    toAssetId: params.toAssetId,
                    amount: params.amount,
                    amountSide: 'target',
                    order: 'RECOMMENDED',
                    gasMode: params.gasMode,
                    recipientAddress: params.recipientAddress,
                    reference: params.reference,
                    metadata: params.metadata,
                }
            ),
        sendInProgressAlert: alertFloatTopUpInProgress,
        sendFailedAlert: alertFloatTopUpFailed,
        nowMs: () => Date.now(),
        delay: (ms) => defaultDelay(ms).then(() => undefined),
        config,
    };
};

const resolveDeps = (overrides?: Partial<FloatTopUpDeps>): FloatTopUpDeps => {
    const base = productionDeps();
    return { ...base, ...overrides, config: overrides?.config ?? base.config };
};

const swapSucceeded = (swap: SwapRecord | null | undefined): boolean => {
    if (!swap) return false;
    if (swap.confirmed === true) return true;
    return classifyBlockradarTransactionStatus(swap.status).outcome === 'success';
};

const swapFailed = (swap: SwapRecord | null | undefined): boolean =>
    !!swap && classifyBlockradarTransactionStatus(swap.status).outcome === 'failed';

const swapStatusUnknown = (swap: SwapRecord | null | undefined): boolean =>
    !!swap && !classifyBlockradarTransactionStatus(swap.status).known;

export async function assessOfframpFloatAtQuote(
    params: {
        sourceNetwork: AllSupportedBlockchains;
        sourceAsset: string;
        debitAmount: string | number;
    },
    overrides?: Partial<FloatTopUpDeps>
): Promise<QuoteFloatAssessment> {
    const deps = resolveDeps(overrides);
    if (!(await deps.isFeatureEnabled())) return { kind: 'not_needed' };
    if (params.sourceNetwork === BASE) return { kind: 'not_needed' };
    if (!isFloatTopUpSourceSupported(params.sourceAsset, params.sourceNetwork)) {
        return { kind: 'unsupported' };
    }
    try {
        const gap = shortfallUsdc(
            await deps.readBaseUsdc(),
            params.debitAmount,
            deps.config.bufferUsdc
        );
        if (gap.lte(0)) return { kind: 'not_needed' };
        return { kind: 'needed', shortfall: gap.toFixed() };
    } catch (error) {
        logSync('error', 'Blockradar offramp Base USDC balance read failed; skipping top-up', {
            error: error instanceof Error ? error.message : String(error),
            sourceNetwork: params.sourceNetwork,
        });
        return { kind: 'not_needed' };
    }
}

const creditLanded = async (
    deps: FloatTopUpDeps,
    swapAmount: string,
    baseUsdcAtStart?: string
): Promise<boolean> => {
    try {
        return baseReceivedFullSwap(await deps.readBaseUsdc(), swapAmount, baseUsdcAtStart);
    } catch (error) {
        logSync(
            'error',
            'Blockradar offramp Base USDC balance read failed while waiting for float top-up',
            {
                error: error instanceof Error ? error.message : String(error),
            }
        );
        return false;
    }
};

async function waitForSwap(
    deps: FloatTopUpDeps,
    sourceNetwork: AllSupportedBlockchains,
    reference: string,
    startedAtMs: number,
    funded: { swapAmount: string; baseUsdcAtStart?: string },
    logContext?: { transactionId: string }
): Promise<SwapRecord | null> {
    const deadline = startedAtMs + deps.config.timeoutMs;
    let latest: SwapRecord | null = null;
    let loggedUnknownStatus: string | undefined;
    const lookup = async (): Promise<SwapRecord | null> => {
        try {
            return await deps.getSwapByReference(sourceNetwork, reference);
        } catch (error) {
            logSync('error', 'Blockradar float top-up swap poll failed', {
                error: error instanceof Error ? error.message : String(error),
                transactionId: logContext?.transactionId,
                reference,
            });
            return latest;
        }
    };
    while (deps.nowMs() < deadline) {
        latest = await lookup();
        if (swapFailed(latest)) return latest;
        const fundedNow = await creditLanded(deps, funded.swapAmount, funded.baseUsdcAtStart);
        if (swapSucceeded(latest) && fundedNow) return latest;
        if (swapStatusUnknown(latest) && fundedNow) return latest;
        if (swapStatusUnknown(latest) && latest?.status !== loggedUnknownStatus) {
            loggedUnknownStatus = latest?.status;
            logSync('warn', 'Blockradar float top-up swap poll saw unknown status', {
                rawStatus: latest?.status,
                swapId: latest?.id,
                transactionId: logContext?.transactionId,
                reference,
            });
        }
        await deps.delay(deps.config.pollMs);
    }
    return (latest ?? (await lookup())) as SwapRecord | null;
}

export async function ensureOfframpFloatForPayout(
    params: {
        transactionId: string;
        sourceNetwork: AllSupportedBlockchains;
        sourceAsset: string;
        debitAmount: string;
        phone?: string | null;
        existing?: FloatTopUpMetadata;
        persist: (meta: FloatTopUpMetadata) => Promise<void>;
    },
    overrides?: Partial<FloatTopUpDeps>
): Promise<FloatTopUpOutcome> {
    const deps = resolveDeps(overrides);
    const reference = params.existing?.reference ?? referenceForFloatTopUp(params.transactionId);
    let gasMode: FloatTopUpGasMode | undefined;
    const fail = async (
        reason: string,
        refundable: true,
        extra?: { swapId?: string; rawStatus?: string }
    ): Promise<Extract<FloatTopUpOutcome, { kind: 'failed' }>> => {
        try {
            await deps.sendFailedAlert({
                transactionId: params.transactionId,
                reference,
                reason,
                amount: params.debitAmount,
                sourceNetwork: params.sourceNetwork,
                sourceAsset: params.sourceAsset,
                phone: params.phone,
                gasMode,
                swapId: extra?.swapId,
                rawStatus: extra?.rawStatus,
            });
        } catch (error) {
            logSync('error', 'Blockradar float top-up failure alert failed', {
                error: error instanceof Error ? error.message : String(error),
                transactionId: params.transactionId,
            });
        }
        return { kind: 'failed', reference, reason, refundable };
    };

    if (params.existing?.status === 'confirmed' && params.existing.swapId) {
        return {
            kind: 'confirmed',
            reference: params.existing.reference,
            swapId: params.existing.swapId,
        };
    }

    let swapAmount = params.existing?.amount ?? payoutSwapAmountUsdc(params.debitAmount);
    let baseUsdcAtStart = params.existing?.baseUsdcAtStart;

    let existingSwap: SwapRecord | null;
    try {
        existingSwap = await deps.getSwapByReference(params.sourceNetwork, reference);
    } catch (error) {
        logSync('error', 'Blockradar float top-up swap lookup failed', {
            error: error instanceof Error ? error.message : String(error),
            transactionId: params.transactionId,
        });
        if (params.existing) {
            return {
                kind: 'uncertain',
                reference,
                reason: 'swap_lookup_failed',
                refundable: false,
            };
        }
        existingSwap = null;
    }
    if (swapSucceeded(existingSwap) && existingSwap?.id) {
        if (await creditLanded(deps, swapAmount, baseUsdcAtStart)) {
            const confirmed: FloatTopUpMetadata = {
                reference,
                startedAt: params.existing?.startedAt ?? new Date(deps.nowMs()).toISOString(),
                sourceNetwork: params.sourceNetwork,
                sourceAsset: params.sourceAsset,
                amount: swapAmount,
                baseUsdcAtStart,
                swapId: existingSwap.id,
                status: 'confirmed',
            };
            await params.persist(confirmed);
            return { kind: 'confirmed', reference, swapId: existingSwap.id };
        }
    } else if (swapFailed(existingSwap)) {
        return fail('swap_failed', true);
    }

    if (!existingSwap && !params.existing) {
        if (!(await deps.isFeatureEnabled())) return { kind: 'not_needed' };
        if (params.sourceNetwork === BASE) return { kind: 'not_needed' };
        if (!isFloatTopUpSourceSupported(params.sourceAsset, params.sourceNetwork)) {
            return { kind: 'not_needed' };
        }

        let baseUsdc: string;
        let gap: Decimal;
        try {
            baseUsdc = await deps.readBaseUsdc();
            gap = shortfallUsdc(baseUsdc, params.debitAmount, deps.config.bufferUsdc);
        } catch (error) {
            logSync('error', 'Blockradar offramp Base USDC balance read failed at execute', {
                error: error instanceof Error ? error.message : String(error),
                transactionId: params.transactionId,
            });
            return { kind: 'not_needed' };
        }
        if (gap.lte(0)) return { kind: 'not_needed' };

        const sourceAddressId = peekPlatformAddressId(
            'offramp-hot-wallet',
            params.sourceNetwork
        ).trim();
        const fromListItemId = sourceStableAssetId(params.sourceAsset, params.sourceNetwork);
        if (!sourceAddressId || !fromListItemId) {
            return fail('unsupported_source', true);
        }

        swapAmount = payoutSwapAmountUsdc(params.debitAmount);
        baseUsdcAtStart = baseUsdc;
        const fromAssetId = getBlockradarAssetId(fromListItemId);
        try {
            const sourceBalance = await deps.readSourceBalance({
                sourceNetwork: params.sourceNetwork,
                sourceAddressId,
                fromAssetId,
            });
            if (!sourceHasFullSwapAmount(sourceBalance, swapAmount)) {
                return fail('source_insufficient', true);
            }
        } catch (error) {
            logSync('error', 'Blockradar float top-up source balance check failed', {
                error: error instanceof Error ? error.message : String(error),
                transactionId: params.transactionId,
                sourceNetwork: params.sourceNetwork,
            });
            return fail('source_insufficient', true);
        }
        const toAssetId = getBlockradarAssetId('usdc-base');
        const recipientAddress = await deps.getBaseRecipientAddress();
        const quoteParams = {
            sourceNetwork: params.sourceNetwork,
            sourceAddressId,
            fromAssetId,
            toAssetId,
            amount: swapAmount,
            recipientAddress,
        };
        try {
            await deps.quoteSwap({ ...quoteParams, gasMode: 'gasless' });
            gasMode = 'gasless';
        } catch (error) {
            if (!isGaslessSwapUnavailableError(error)) {
                logSync('error', 'Blockradar float top-up swap quote failed', {
                    ...quoteFailureLogFields(error),
                    transactionId: params.transactionId,
                    sourceNetwork: params.sourceNetwork,
                    gasMode: 'gasless',
                });
                gasMode = 'gasless';
                return fail('swap_quote_failed', true);
            }
            logSync(
                'warn',
                'Blockradar float top-up gasless quote unavailable; retrying standard',
                {
                    ...quoteFailureLogFields(error),
                    transactionId: params.transactionId,
                    sourceNetwork: params.sourceNetwork,
                }
            );
            try {
                await deps.quoteSwap({ ...quoteParams, gasMode: 'standard' });
                gasMode = 'standard';
            } catch (retryError) {
                logSync('error', 'Blockradar float top-up swap quote failed', {
                    ...quoteFailureLogFields(retryError),
                    transactionId: params.transactionId,
                    sourceNetwork: params.sourceNetwork,
                    gasMode: 'standard',
                });
                gasMode = 'standard';
                return fail('swap_quote_failed', true);
            }
        }

        const pending: FloatTopUpMetadata = {
            reference,
            startedAt: new Date(deps.nowMs()).toISOString(),
            sourceNetwork: params.sourceNetwork,
            sourceAsset: params.sourceAsset,
            amount: swapAmount,
            baseUsdcAtStart,
            status: 'pending',
        };
        await params.persist(pending);

        let executed: SwapRecord;
        try {
            executed = await deps.executeSwap({
                sourceNetwork: params.sourceNetwork,
                sourceAddressId,
                fromAssetId,
                toAssetId,
                amount: swapAmount,
                recipientAddress,
                reference,
                gasMode: gasMode ?? 'gasless',
                metadata: {
                    reason: 'blockradar-offramp-float-topup',
                    transactionId: params.transactionId,
                },
            });
        } catch (error) {
            const recovered = await deps.getSwapByReference(params.sourceNetwork, reference);
            if (swapSucceeded(recovered) && recovered?.id) {
                executed = recovered;
            } else if (recovered && !swapFailed(recovered)) {
                executed = recovered;
            } else if (isRejectedBeforeProcessing(error)) {
                return fail('swap_rejected', true);
            } else {
                const uncertain: FloatTopUpOutcome = {
                    kind: 'uncertain',
                    reference,
                    reason: error instanceof Error ? error.message : 'swap_execute_unknown',
                    refundable: false,
                };
                try {
                    await deps.sendFailedAlert({
                        transactionId: params.transactionId,
                        reference,
                        reason: `uncertain: ${uncertain.reason}`,
                        amount: swapAmount,
                        sourceNetwork: params.sourceNetwork,
                        sourceAsset: params.sourceAsset,
                        phone: params.phone,
                        gasMode,
                    });
                } catch {
                    // Alert failure must not hide the uncertain outcome.
                }
                return uncertain;
            }
        }

        if (executed.id) {
            await params.persist({ ...pending, swapId: executed.id, status: 'pending' });
        }
        try {
            await deps.sendInProgressAlert({
                transactionId: params.transactionId,
                swapId: executed.id,
                reference,
                amount: swapAmount,
                sourceNetwork: params.sourceNetwork,
                sourceAsset: params.sourceAsset,
                phone: params.phone,
                gasMode,
            });
        } catch (error) {
            logSync('error', 'Blockradar float top-up in-progress alert failed', {
                error: error instanceof Error ? error.message : String(error),
                transactionId: params.transactionId,
            });
        }
    }

    const startedAtMs = params.existing?.startedAt
        ? Date.parse(params.existing.startedAt)
        : deps.nowMs();
    const waitStart = Number.isFinite(startedAtMs) ? startedAtMs : deps.nowMs();
    const latest = await waitForSwap(
        deps,
        params.sourceNetwork,
        reference,
        waitStart,
        {
            swapAmount,
            baseUsdcAtStart,
        },
        { transactionId: params.transactionId }
    );
    const funded = await creditLanded(deps, swapAmount, baseUsdcAtStart);
    if (latest?.id && funded && (swapSucceeded(latest) || swapStatusUnknown(latest))) {
        await params.persist({
            reference,
            startedAt: new Date(waitStart).toISOString(),
            sourceNetwork: params.sourceNetwork,
            sourceAsset: params.sourceAsset,
            amount: swapAmount,
            baseUsdcAtStart,
            swapId: latest.id,
            status: 'confirmed',
        });
        return { kind: 'confirmed', reference, swapId: latest.id };
    }
    if (swapFailed(latest)) {
        return fail('swap_failed', true, { swapId: latest?.id, rawStatus: latest?.status });
    }
    return fail('swap_timeout', true, {
        swapId: latest?.id ?? params.existing?.swapId,
        rawStatus: latest?.status,
    });
}

export function parseSourceNetwork(
    chainName: string | null | undefined
): AllSupportedBlockchains | null {
    if (!chainName) return null;
    try {
        return normalizeBlockchainInput(chainName);
    } catch {
        return null;
    }
}
