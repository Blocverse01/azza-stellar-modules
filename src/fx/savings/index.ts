import Decimal from 'decimal.js';
import { Effect } from 'effect';
import { and, eq } from 'drizzle-orm';
import FeatureFlagService from '@/app/FeatureFlag/FeatureFlagService';
import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import { getBlockradarAssetId } from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { normalizeNetworkForDb } from '@/app/WalletManagement/WalletActivationService';
import env from '@/constants/env';
import {
    SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX,
    SAVINGS_STAKE_REFERENCE_PREFIX,
    SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX,
    SAVINGS_UNSTAKE_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_FEE_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX,
} from '@/constants/strings';
import { db } from '@/db/drizzle';
import { savingsAccounts } from '@/db/schema/savings';
import { userV2 } from '@/db/schema/user';
import { userBlockradarWallet } from '@/db/schema/wallet';
import {
    BalanceRequestSchema,
    OperationRequestSchema,
    PrepareDepositRequestSchema,
    PrepareWithdrawalRequestSchema,
    WithdrawalRequestSchema,
} from '@/fx/savings/contracts/savings-request';
import { poolPositionService } from '@/fx/savings/domain/PoolPositionService';
import { savingsLedgerService } from '@/fx/savings/domain/SavingsLedgerService';
import { utilizationGuardService } from '@/fx/savings/domain/UtilizationGuardService';
import {
    calculateSavingsFeeQuote,
    calculateInventoryWithdrawalFeeQuote,
    parsePositiveFeeCap,
    requireFeePayerXlm,
    requireSavingsFeePayer,
    sponsoredFeeForInnerTransaction,
} from '@/fx/savings/domain/SavingsFeeService';
import { assertSavingsNetworkEnabled } from '@/fx/savings/domain/savings-network-policy';
import { isWithdrawalFeeWithinCap } from '@/fx/savings/domain/withdrawal-calculations';
import { SavingsInvariantError, SavingsUnavailableError } from '@/fx/savings/shared/errors';
import { buildDepositFailureNotification } from '@/fx/savings/shared/deposit-failure';
import type {
    AssembledBlendTransaction,
    SavingsFundingRoute,
    SavingsProviderEvent,
    SavingsWithdrawalDestinationChain,
} from '@/fx/savings/shared/types';
import { enqueueSavingsStage } from '@/fx/savings/queue/integration';
import azzaWalletManager from '@/runtime/wallet';
import platformWalletManager, { getPlatformAddressId } from '@/runtime/platform-wallets';

const CONFIRMATION_TTL_MS = 10 * 60_000;
const WITHDRAWAL_LIQUIDITY_TTL_MS = 60 * 60_000;

const requireSavingsNetworkEnabled = () =>
    assertSavingsNetworkEnabled({
        environment: env.WEB3_ENVIRONMENT,
        mainnetEnabled: env.BLEND_SAVINGS_MAINNET_ENABLED,
    });

const requireDepositFlag = async () => {
    if (!(await FeatureFlagService.isFeatureEnabled(FeatureFlagKey.BLEND_SAVINGS))) {
        throw new SavingsUnavailableError({ message: 'Blend savings deposits are unavailable' });
    }
};

const requireWithdrawalFlag = async () => {
    if (!(await FeatureFlagService.isFeatureEnabled(FeatureFlagKey.BLEND_SAVINGS_WITHDRAWALS))) {
        throw new SavingsUnavailableError({ message: 'Blend savings withdrawals are unavailable' });
    }
};

const requireVerifiedKyc = async (userId: string) => {
    const [user] = await db.select().from(userV2).where(eq(userV2.id, userId)).limit(1);
    if (!user || user.kycStatus?.trim().toUpperCase() !== 'VERIFIED') {
        throw new SavingsUnavailableError({ message: 'Verified KYC is required for savings' });
    }
};

const buildDirectSupply = async (
    stellarAddress: string,
    amountUsdc: string
): Promise<AssembledBlendTransaction> => {
    const { BlendV2Service, SorobanRpcClientLive } =
        await import('@/fx/savings/integrations/BlendV2Service');
    return Effect.runPromise(
        Effect.flatMap(BlendV2Service, (service) =>
            service.buildSupplyRequest({ stellarAddress, amountUsdc })
        ).pipe(
            Effect.provide(BlendV2Service.Default),
            Effect.provide(SorobanRpcClientLive)
        ) as Effect.Effect<AssembledBlendTransaction, unknown, never>
    );
};

const buildDirectWithdrawal = async (input: {
    stellarAddress: string;
    mode: 'partial' | 'full';
    amountUsdc?: string;
}): Promise<AssembledBlendTransaction> => {
    const { BlendV2Service, SorobanRpcClientLive } =
        await import('@/fx/savings/integrations/BlendV2Service');
    return Effect.runPromise(
        Effect.flatMap(BlendV2Service, (service) => service.buildWithdrawRequest(input)).pipe(
            Effect.provide(BlendV2Service.Default),
            Effect.provide(SorobanRpcClientLive)
        ) as Effect.Effect<AssembledBlendTransaction, unknown, never>
    );
};

const getWithdrawalFeeCap = () =>
    parsePositiveFeeCap(
        env.BLEND_SAVINGS_MAX_WITHDRAWAL_FEE_XLM,
        'Blend savings withdrawal fee cap'
    );

const getDepositFeeCap = () =>
    parsePositiveFeeCap(env.BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM, 'Blend savings deposit fee cap');

const getStoredStellarWallet = async (userId: string) => {
    const [wallet] = await db
        .select()
        .from(userBlockradarWallet)
        .where(
            and(
                eq(userBlockradarWallet.userId, userId),
                eq(userBlockradarWallet.blockchainNetwork, 'STELLAR')
            )
        )
        .limit(1);
    return wallet ?? null;
};

const getStoredSourceWallet = async (userId: string, network: string) => {
    const [wallet] = await db
        .select()
        .from(userBlockradarWallet)
        .where(
            and(
                eq(userBlockradarWallet.userId, userId),
                eq(userBlockradarWallet.blockchainNetwork, normalizeNetworkForDb(network))
            )
        )
        .limit(1);
    return wallet ?? null;
};

const resolveWithdrawalDestination = async (
    userId: string,
    destinationChain: SavingsWithdrawalDestinationChain,
    amountUsdc: string
) => {
    const destinationWallet = await azzaWalletManager.getUserWallet(userId, destinationChain);
    const payoutTreasuryAddressId = await getPlatformAddressId(
        'savings-hot-wallet',
        destinationChain
    );
    const stellarTreasuryAddressId = await getPlatformAddressId('savings-hot-wallet', 'Stellar');
    if (!payoutTreasuryAddressId || !stellarTreasuryAddressId) {
        throw new SavingsUnavailableError({
            message: `${destinationChain} savings withdrawal inventory is not configured`,
        });
    }
    const [payoutTreasury, stellarTreasury] = await Promise.all([
        platformWalletManager.getUserWallet('savings-hot-wallet', destinationChain),
        platformWalletManager.getUserWallet('savings-hot-wallet', 'Stellar'),
    ]);
    if (
        payoutTreasury.id !== payoutTreasuryAddressId ||
        stellarTreasury.id !== stellarTreasuryAddressId
    ) {
        throw new SavingsUnavailableError({
            message: 'Savings withdrawal treasury configuration is inconsistent',
        });
    }
    const destinationUsdc = azzaWalletManager.searchAssets({
        network: destinationChain,
        tokenName: 'USDC',
    })[0];
    if (!destinationUsdc) {
        throw new SavingsUnavailableError({
            message: `USDC is not configured on ${destinationChain}`,
        });
    }
    const payoutFee = await getMasterWalletClient(destinationChain).getWithdrawNetworkFee(
        payoutTreasuryAddressId,
        {
            amount: amountUsdc,
            address: destinationWallet.address,
            assetId: getBlockradarAssetId(destinationUsdc.listItemId),
        }
    );
    return {
        destinationWallet,
        destinationUsdc,
        payoutTreasury,
        payoutTreasuryAddressId,
        stellarTreasury,
        stellarTreasuryAddressId,
        destinationTransferFeeUsd: new Decimal(payoutFee.networkFeeInUSD).toFixed(7),
    } as const;
};

const findSource = async (userId: string, amountUsdc: string) => {
    const feePayer = await requireSavingsFeePayer();
    const depositFeeCapXlm = getDepositFeeCap();
    const stellarWallet = await getStoredStellarWallet(userId);
    await requireFeePayerXlm(depositFeeCapXlm);
    let rejectionMessage: string | null = null;
    for (const network of azzaWalletManager.getSupportedNetworks()) {
        const balances = await azzaWalletManager.getNetworkBalances(userId, network);
        const balance = balances.find(
            (candidate) =>
                candidate.asset.tokenName.toUpperCase() === 'USDC' &&
                new Decimal(candidate.balance).gte(amountUsdc)
        );
        if (!balance) continue;
        const asset = balance.asset;
        const assetId = asset.listItemId;

        const sourceWallet = await getStoredSourceWallet(userId, network);
        if (!sourceWallet) continue;

        // Inventory routes fund Stellar later; simulating against an existing but
        // unfunded Stellar wallet here would reject a valid cross-chain deposit.
        let blendFeeXlm = depositFeeCapXlm;
        if (network === 'Stellar') {
            if (!stellarWallet) continue;
            const assembled = await buildDirectSupply(stellarWallet.address, amountUsdc);
            blendFeeXlm = sponsoredFeeForInnerTransaction(assembled.networkFeeXlm);
            if (new Decimal(blendFeeXlm).gt(depositFeeCapXlm)) {
                throw new SavingsUnavailableError({
                    message: 'The Blend deposit fee exceeds the configured safety cap',
                });
            }
            const sourceFee = await getMasterWalletClient('Stellar').getWithdrawNetworkFee(
                sourceWallet.addressId,
                {
                    amount: amountUsdc,
                    address: feePayer.address,
                    assetId: getBlockradarAssetId(assetId),
                }
            );
            const feeQuote = await calculateSavingsFeeQuote({
                blendFeeXlm,
                sourceTransferFeeUsd: sourceFee.networkFeeInUSD,
            });
            if (
                new Decimal(balance.balance).lt(new Decimal(amountUsdc).plus(feeQuote.maxFeeUsdc))
            ) {
                rejectionMessage ??= 'The Stellar USDC balance cannot cover the deposit and fee';
                continue;
            }
            return {
                fundingRoute: 'stellar_direct' as const satisfies SavingsFundingRoute,
                asset,
                assetId,
                balance: new Decimal(balance.balance).toFixed(7),
                treasuryAddressId: null,
                treasuryAddress: null,
                sourceNetworkFeeAmount: new Decimal(sourceFee.networkFee).toFixed(7),
                sourceNetworkFeeUsd: new Decimal(sourceFee.networkFeeInUSD).toFixed(7),
                blendFeeXlm,
                ...feeQuote,
                feePayer,
            };
        }

        const treasuryAddressId = await getPlatformAddressId('savings-hot-wallet', network);
        if (!treasuryAddressId) {
            rejectionMessage ??= `The ${network} savings treasury is not configured`;
            continue;
        }
        const treasury = await platformWalletManager.getUserWallet('savings-hot-wallet', network);
        const fee = await getMasterWalletClient(network).getWithdrawNetworkFee(
            sourceWallet.addressId,
            {
                amount: amountUsdc,
                address: treasury.address,
                assetId: getBlockradarAssetId(assetId),
            }
        );
        const feeQuote = await calculateSavingsFeeQuote({
            blendFeeXlm,
            sourceTransferFeeUsd: fee.networkFeeInUSD,
        });
        if (new Decimal(balance.balance).lt(new Decimal(amountUsdc).plus(feeQuote.maxFeeUsdc))) {
            rejectionMessage ??= `The ${network} USDC balance cannot cover the deposit and fee`;
            continue;
        }
        return {
            fundingRoute: 'inventory' as const satisfies SavingsFundingRoute,
            asset,
            assetId,
            balance: new Decimal(balance.balance).toFixed(7),
            treasuryAddressId,
            treasuryAddress: treasury.address,
            sourceNetworkFeeAmount: new Decimal(fee.networkFee).toFixed(7),
            sourceNetworkFeeUsd: new Decimal(fee.networkFeeInUSD).toFixed(7),
            blendFeeXlm,
            ...feeQuote,
            feePayer,
        };
    }
    throw new SavingsUnavailableError({
        message: rejectionMessage ?? 'No supported USDC balance can cover this savings deposit',
    });
};

export const prepareDeposit = async (raw: unknown) => {
    const input = PrepareDepositRequestSchema.parse(raw);
    requireSavingsNetworkEnabled();
    await requireDepositFlag();
    await requireVerifiedKyc(input.userId);
    if (!env.BLEND_POOL_ID || !env.SOROBAN_RPC_URL) {
        throw new SavingsUnavailableError({
            message: 'Blend pool or Soroban RPC is not configured',
        });
    }
    const [source, pool] = await Promise.all([
        findSource(input.userId, input.amountUsdc),
        poolPositionService.readPool(),
    ]);
    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString();
    const { operation, existing } = await savingsLedgerService.prepare({
        userId: input.userId,
        poolId: env.BLEND_POOL_ID,
        amountUsdc: new Decimal(input.amountUsdc).toFixed(7),
        fundingRoute: source.fundingRoute,
        sourceChain: source.asset.network,
        sourceAssetId: source.assetId,
        sourceTreasuryAddressId: source.treasuryAddressId,
        sourceTreasuryAddress: source.treasuryAddress,
        networkFeeAmount: source.sourceNetworkFeeAmount,
        networkFeeAssetId: `native:${source.asset.network}`,
        estimatedBlendFeeXlm: source.blendFeeXlm,
        estimatedFeeUsdc: source.estimatedFeeUsdc,
        maxFeeUsdc: source.maxFeeUsdc,
        feePayerWalletId: source.feePayer.walletId,
        feePayerAddress: source.feePayer.address,
        expiresAt,
    });
    return {
        operationId: operation.id,
        amountUsdc: operation.amountUsdc,
        estimatedNetworkFeeXlm: operation.estimatedBlendFeeXlm,
        estimatedFeeUsdc: operation.estimatedFeeUsdc,
        maximumFeeUsdc: operation.maxFeeUsdc,
        fundingRoute: operation.fundingRoute,
        sourceChain: operation.sourceChain,
        sourceAssetId: operation.sourceAssetId,
        currentApy: pool.apy,
        expiresAt: operation.confirmationExpiresAt,
        resumed: existing,
    } as const;
};

export const confirmDeposit = async (raw: unknown) => {
    const input = OperationRequestSchema.parse(raw);
    requireSavingsNetworkEnabled();
    const row = await savingsLedgerService.getOperationForUser(input.operationId, input.userId);
    if (!row) throw new SavingsUnavailableError({ message: 'Savings operation was not found' });
    if (row.operation.status !== 'awaiting_confirmation') {
        return { operationId: input.operationId, status: row.operation.status, duplicate: true };
    }
    if (new Date(row.operation.confirmationExpiresAt).getTime() <= Date.now()) {
        const cancelled = await savingsLedgerService.cancel(input.operationId, input.userId);
        return {
            operationId: input.operationId,
            status: cancelled?.status ?? 'not_found',
            duplicate: cancelled?.status !== 'cancelled',
            expired: cancelled?.status === 'cancelled',
        } as const;
    }

    await requireDepositFlag();
    await requireVerifiedKyc(input.userId);

    await poolPositionService.readPool();
    const sourceBalance = await azzaWalletManager.getAssetBalance({
        userId: input.userId,
        assetId: row.operation.sourceAssetId,
    });
    if (
        new Decimal(sourceBalance.balance).lt(
            new Decimal(row.operation.amountUsdc).plus(row.operation.maxFeeUsdc)
        )
    ) {
        throw new SavingsUnavailableError({
            message: 'USDC balance cannot cover the savings principal and authorized fee',
        });
    }

    const feePayer = await requireSavingsFeePayer();
    if (
        feePayer.walletId !== row.operation.feePayerWalletId ||
        feePayer.address !== row.operation.feePayerAddress
    ) {
        throw new SavingsUnavailableError({
            message: 'Savings fee-payer configuration changed; request a new quote',
        });
    }
    await requireFeePayerXlm(getDepositFeeCap());

    if (row.operation.fundingRoute === 'stellar_direct') {
        const wallet = await getStoredStellarWallet(input.userId);
        if (!wallet) {
            throw new SavingsUnavailableError({
                message: 'The Stellar source wallet is no longer available',
            });
        }
        if (row.account.stellarAddress && row.account.stellarAddress !== wallet.address) {
            throw new SavingsUnavailableError({
                message: 'The Stellar savings address does not match the source wallet',
            });
        }
        const assembled = await buildDirectSupply(wallet.address, row.operation.amountUsdc);
        const sponsoredBlendFeeXlm = sponsoredFeeForInnerTransaction(assembled.networkFeeXlm);
        if (new Decimal(sponsoredBlendFeeXlm).gt(getDepositFeeCap())) {
            throw new SavingsUnavailableError({
                message:
                    'The network fee now exceeds the maximum you authorized; request a new savings quote',
            });
        }
        const fee = await getMasterWalletClient('Stellar').getWithdrawNetworkFee(wallet.addressId, {
            amount: row.operation.estimatedFeeUsdc,
            address: feePayer.address,
            assetId: getBlockradarAssetId(row.operation.sourceAssetId),
        });
        const feeQuote = await calculateSavingsFeeQuote({
            blendFeeXlm: sponsoredBlendFeeXlm,
            sourceTransferFeeUsd: fee.networkFeeInUSD,
        });
        if (new Decimal(feeQuote.estimatedFeeUsdc).gt(row.operation.maxFeeUsdc)) {
            throw new SavingsUnavailableError({
                message:
                    'The network fee now exceeds the maximum you authorized; request a new savings quote',
            });
        }
        const confirmed = await savingsLedgerService.confirmStellarDirect({
            operationId: input.operationId,
            userId: input.userId,
            chargedFeeUsdc: feeQuote.estimatedFeeUsdc,
        });
        if (confirmed.newlyConfirmed) {
            const attempt = await savingsLedgerService.createAttempt(
                (await import('@/db/schema/savings')).savingsSourceDebitAttempts,
                input.operationId,
                SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX
            );
            await enqueueSavingsStage('source-debit', input.operationId, attempt.attemptIndex);
        }
        return {
            operationId: input.operationId,
            status: confirmed.operation.status,
            duplicate: !confirmed.newlyConfirmed,
            expired: confirmed.expired,
        } as const;
    }

    const configuredSourceTreasuryId = await getPlatformAddressId(
        'savings-hot-wallet',
        row.operation.sourceChain as Parameters<typeof getPlatformAddressId>[1]
    );
    if (
        !row.operation.sourceTreasuryAddress ||
        configuredSourceTreasuryId !== row.operation.sourceTreasuryAddressId
    ) {
        throw new SavingsUnavailableError({
            message: 'Source savings treasury configuration changed',
        });
    }
    const sourceWallet = await getStoredSourceWallet(input.userId, row.operation.sourceChain);
    if (!sourceWallet) {
        throw new SavingsUnavailableError({ message: 'The source wallet is unavailable' });
    }
    const fee = await getMasterWalletClient(
        row.operation.sourceChain as Parameters<typeof getMasterWalletClient>[0]
    ).getWithdrawNetworkFee(sourceWallet.addressId, {
        amount: new Decimal(row.operation.amountUsdc)
            .plus(row.operation.estimatedFeeUsdc)
            .toFixed(7),
        address: row.operation.sourceTreasuryAddress,
        assetId: getBlockradarAssetId(row.operation.sourceAssetId),
    });
    const feeQuote = await calculateSavingsFeeQuote({
        blendFeeXlm: row.operation.estimatedBlendFeeXlm,
        sourceTransferFeeUsd: fee.networkFeeInUSD,
    });
    if (new Decimal(feeQuote.estimatedFeeUsdc).gt(row.operation.maxFeeUsdc)) {
        throw new SavingsUnavailableError({
            message:
                'The network fee now exceeds the maximum you authorized; request a new savings quote',
        });
    }
    const stellarUsdc = azzaWalletManager.searchAssets({
        network: 'Stellar',
        tokenName: 'USDC',
    })[0];
    const stellarXlm = azzaWalletManager.searchAssets({ network: 'Stellar', tokenName: 'XLM' })[0];
    if (!stellarUsdc || !stellarXlm) {
        throw new SavingsUnavailableError({
            message: 'Stellar treasury assets are not configured',
        });
    }
    const stellarTreasuryAddressId = await getPlatformAddressId('savings-hot-wallet', 'Stellar');
    if (!stellarTreasuryAddressId) {
        throw new SavingsUnavailableError({
            message: 'Stellar savings treasury is not configured',
        });
    }
    const stellarClient = getMasterWalletClient('Stellar');
    const xlm = await stellarClient.getBalance(
        stellarTreasuryAddressId,
        getBlockradarAssetId(stellarXlm.listItemId),
        { bypassCache: true }
    );
    if (new Decimal(xlm.balance).lte(0)) {
        throw new SavingsUnavailableError({ message: 'Stellar treasury has no XLM fee balance' });
    }
    const confirmed = await savingsLedgerService.confirmInventory({
        operationId: input.operationId,
        userId: input.userId,
        getAvailableStellarUsdc: async () => {
            const balance = await stellarClient.getBalance(
                stellarTreasuryAddressId,
                getBlockradarAssetId(stellarUsdc.listItemId),
                { bypassCache: true }
            );
            return balance.balance;
        },
        treasuryAddressId: stellarTreasuryAddressId,
        chargedFeeUsdc: feeQuote.estimatedFeeUsdc,
    });
    if (confirmed.newlyConfirmed) {
        const attempt = await savingsLedgerService.createAttempt(
            // the ledger is the only writer; the concrete table stays inside the service boundary
            (await import('@/db/schema/savings')).savingsSourceDebitAttempts,
            input.operationId,
            SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX
        );
        await enqueueSavingsStage('source-debit', input.operationId, attempt.attemptIndex);
    }
    return {
        operationId: input.operationId,
        status: confirmed.operation.status,
        duplicate: !confirmed.newlyConfirmed,
        expired: confirmed.expired,
    };
};

export const cancelDeposit = async (raw: unknown) => {
    const input = OperationRequestSchema.parse(raw);
    const operation = await savingsLedgerService.cancel(input.operationId, input.userId);
    return { operationId: input.operationId, status: operation?.status ?? 'not_found' } as const;
};

export const prepareWithdrawal = async (raw: unknown) => {
    const input = PrepareWithdrawalRequestSchema.parse(raw);
    requireSavingsNetworkEnabled();
    await requireWithdrawalFlag();
    await requireVerifiedKyc(input.userId);
    if (!env.BLEND_POOL_ID || !env.SOROBAN_RPC_URL) {
        throw new SavingsUnavailableError({
            message: 'Blend pool or Soroban RPC is not configured',
        });
    }
    const account = await savingsLedgerService.getAccountForUser(input.userId, env.BLEND_POOL_ID);
    if (!account?.stellarAddress || !account.stellarAddressId || account.status !== 'active') {
        throw new SavingsUnavailableError({ message: 'No Blend savings position was found' });
    }
    const [position, guard] = await Promise.all([
        poolPositionService.getPosition(account.stellarAddress),
        utilizationGuardService.check(),
    ]);
    if (new Decimal(position.currentBalanceUsdc).lte(0)) {
        throw new SavingsUnavailableError({ message: 'Your Blend savings balance is zero' });
    }
    const mode = input.amountUsdc == null ? ('full' as const) : ('partial' as const);
    const amountUsdc = mode === 'partial' ? new Decimal(input.amountUsdc!).toFixed(7) : null;
    if (amountUsdc && new Decimal(amountUsdc).gt(position.currentBalanceUsdc)) {
        throw new SavingsUnavailableError({
            message: 'The withdrawal amount exceeds your current Blend savings balance',
        });
    }
    const maxNetworkFeeXlm = getWithdrawalFeeCap();
    const feePayer = await requireSavingsFeePayer();
    await requireFeePayerXlm(maxNetworkFeeXlm);
    const grossWithdrawalUsdc =
        mode === 'full' ? position.currentBalanceUsdc : (amountUsdc ?? '0.0000000');
    const destination = await resolveWithdrawalDestination(
        input.userId,
        input.destinationChain,
        grossWithdrawalUsdc
    );

    let estimatedNetworkFeeXlm: string | null = null;
    let estimatedFeeUsdc: string | null = null;
    let maxFeeUsdc: string;
    if (!guard.delayed) {
        try {
            const assembled = await buildDirectWithdrawal({
                stellarAddress: account.stellarAddress,
                mode,
                amountUsdc: amountUsdc ?? undefined,
            });
            estimatedNetworkFeeXlm = sponsoredFeeForInnerTransaction(assembled.networkFeeXlm);
            const feeQuote = await calculateInventoryWithdrawalFeeQuote({
                blendFeeXlm: estimatedNetworkFeeXlm,
                sweepFeeXlm: sponsoredFeeForInnerTransaction('0.0000100'),
                destinationTransferFeeUsd: destination.destinationTransferFeeUsd,
            });
            estimatedFeeUsdc = feeQuote.estimatedFeeUsdc;
            maxFeeUsdc = feeQuote.maxFeeUsdc;
        } catch (error) {
            const tag = typeof error === 'object' && error && '_tag' in error ? error._tag : null;
            if (tag !== 'BlendWithdrawalLiquidityError') throw error;
        }
    }
    if (estimatedFeeUsdc === null) {
        const feeQuote = await calculateInventoryWithdrawalFeeQuote({
            blendFeeXlm: maxNetworkFeeXlm,
            sweepFeeXlm: sponsoredFeeForInnerTransaction('0.0000100'),
            destinationTransferFeeUsd: destination.destinationTransferFeeUsd,
        });
        maxFeeUsdc = feeQuote.maxFeeUsdc;
    }
    if (
        estimatedNetworkFeeXlm &&
        !isWithdrawalFeeWithinCap(estimatedNetworkFeeXlm, maxNetworkFeeXlm)
    ) {
        throw new SavingsUnavailableError({
            message: 'The current Blend withdrawal fee exceeds the configured safety cap',
        });
    }
    if (new Decimal(grossWithdrawalUsdc).lte(maxFeeUsdc!)) {
        throw new SavingsUnavailableError({
            message: 'The withdrawal amount is too small to cover its USDC network fee',
        });
    }
    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString();
    let withdrawal;
    try {
        withdrawal = await savingsLedgerService.prepareWithdrawal({
            accountId: account.id,
            mode,
            amountUsdc,
            quotedPositionUsdc: position.currentBalanceUsdc,
            estimatedNetworkFeeXlm,
            maxNetworkFeeXlm,
            estimatedFeeUsdc,
            maxFeeUsdc: maxFeeUsdc!,
            feePayerWalletId: feePayer.walletId,
            feePayerAddress: feePayer.address,
            destinationChain: input.destinationChain,
            destinationAddressId: destination.destinationWallet.id,
            destinationAddress: destination.destinationWallet.address,
            stellarTreasuryAddressId: destination.stellarTreasuryAddressId,
            stellarTreasuryAddress: destination.stellarTreasury.address,
            payoutTreasuryAddressId: destination.payoutTreasuryAddressId,
            payoutTreasuryAddress: destination.payoutTreasury.address,
            utilizationAtQuote: guard.utilization,
            expiresAt,
        });
    } catch {
        throw new SavingsUnavailableError({
            message: 'Another savings request is already in progress',
        });
    }
    return {
        withdrawalId: withdrawal.id,
        mode,
        amountUsdc,
        quotedPositionUsdc: position.currentBalanceUsdc,
        estimatedNetworkFeeXlm,
        maxNetworkFeeXlm,
        estimatedFeeUsdc,
        maxFeeUsdc: maxFeeUsdc!,
        destinationChain: input.destinationChain,
        destinationAddress: destination.destinationWallet.address,
        utilization: guard.utilization,
        liquidityDelayed: guard.delayed || estimatedNetworkFeeXlm === null,
        expiresAt,
    } as const;
};

export const confirmWithdrawal = async (raw: unknown) => {
    const input = WithdrawalRequestSchema.parse(raw);
    requireSavingsNetworkEnabled();
    const row = await savingsLedgerService.getWithdrawalForUser(input.withdrawalId, input.userId);
    if (!row) throw new SavingsUnavailableError({ message: 'Savings withdrawal was not found' });
    if (row.withdrawal.status !== 'awaiting_confirmation') {
        return { withdrawalId: input.withdrawalId, status: row.withdrawal.status, duplicate: true };
    }
    if (new Date(row.withdrawal.confirmationExpiresAt).getTime() <= Date.now()) {
        const cancelled = await savingsLedgerService.cancelWithdrawal(
            input.withdrawalId,
            input.userId
        );
        return {
            withdrawalId: input.withdrawalId,
            status: cancelled?.status ?? 'not_found',
            duplicate: cancelled?.status !== 'cancelled',
            expired: cancelled?.status === 'cancelled',
        } as const;
    }
    await requireWithdrawalFlag();
    await requireVerifiedKyc(input.userId);
    if (!env.BLEND_POOL_ID || !env.SOROBAN_RPC_URL) {
        throw new SavingsUnavailableError({
            message: 'Blend pool or Soroban RPC is not configured',
        });
    }
    const configuredFeeCap = getWithdrawalFeeCap();
    if (!new Decimal(configuredFeeCap).eq(row.withdrawal.maxNetworkFeeXlm)) {
        throw new SavingsUnavailableError({
            message: 'The withdrawal fee policy changed; request a new quote',
        });
    }
    if (
        !row.account.stellarAddress ||
        !row.account.stellarAddressId ||
        row.account.status !== 'active'
    ) {
        throw new SavingsUnavailableError({
            message: 'The savings Stellar address is unavailable',
        });
    }
    const position = await poolPositionService.getPosition(row.account.stellarAddress);
    if (new Decimal(position.currentBalanceUsdc).lte(0)) {
        throw new SavingsUnavailableError({ message: 'Your Blend savings balance is zero' });
    }
    if (
        row.withdrawal.mode === 'partial' &&
        new Decimal(row.withdrawal.amountUsdc!).gt(position.currentBalanceUsdc)
    ) {
        throw new SavingsUnavailableError({
            message:
                'Your balance changed and no longer covers this withdrawal; request a new quote',
        });
    }
    const feePayer = await requireSavingsFeePayer();
    if (
        feePayer.walletId !== row.withdrawal.feePayerWalletId ||
        feePayer.address !== row.withdrawal.feePayerAddress
    ) {
        throw new SavingsUnavailableError({
            message: 'Savings fee-payer configuration changed; request a new quote',
        });
    }
    await requireFeePayerXlm(configuredFeeCap);
    if (
        !row.withdrawal.destinationChain ||
        !row.withdrawal.destinationAddressId ||
        !row.withdrawal.destinationAddress ||
        !row.withdrawal.stellarTreasuryAddressId ||
        !row.withdrawal.stellarTreasuryAddress ||
        !row.withdrawal.payoutTreasuryAddressId ||
        !row.withdrawal.payoutTreasuryAddress
    ) {
        throw new SavingsUnavailableError({
            message: 'The withdrawal destination is not configured; request a new quote',
        });
    }
    const destinationChain = row.withdrawal.destinationChain as SavingsWithdrawalDestinationChain;
    const grossWithdrawalUsdc =
        row.withdrawal.mode === 'full' ? position.currentBalanceUsdc : row.withdrawal.amountUsdc!;
    const destination = await resolveWithdrawalDestination(
        input.userId,
        destinationChain,
        grossWithdrawalUsdc
    );
    if (
        destination.destinationWallet.id !== row.withdrawal.destinationAddressId ||
        destination.destinationWallet.address !== row.withdrawal.destinationAddress ||
        destination.stellarTreasuryAddressId !== row.withdrawal.stellarTreasuryAddressId ||
        destination.stellarTreasury.address !== row.withdrawal.stellarTreasuryAddress ||
        destination.payoutTreasuryAddressId !== row.withdrawal.payoutTreasuryAddressId ||
        destination.payoutTreasury.address !== row.withdrawal.payoutTreasuryAddress
    ) {
        throw new SavingsUnavailableError({
            message: 'Savings withdrawal wallet configuration changed; request a new quote',
        });
    }
    const assembled = await buildDirectWithdrawal({
        stellarAddress: row.account.stellarAddress,
        mode: row.withdrawal.mode,
        amountUsdc: row.withdrawal.amountUsdc ?? undefined,
    });
    const currentBlendFeeXlm = sponsoredFeeForInnerTransaction(assembled.networkFeeXlm);
    if (!isWithdrawalFeeWithinCap(currentBlendFeeXlm, configuredFeeCap)) {
        throw new SavingsUnavailableError({
            message: 'The current Blend withdrawal fee exceeds the configured safety cap',
        });
    }
    const currentFeeQuote = await calculateInventoryWithdrawalFeeQuote({
        blendFeeXlm: currentBlendFeeXlm,
        sweepFeeXlm: sponsoredFeeForInnerTransaction('0.0000100'),
        destinationTransferFeeUsd: destination.destinationTransferFeeUsd,
    });
    if (new Decimal(currentFeeQuote.estimatedFeeUsdc).gt(row.withdrawal.maxFeeUsdc)) {
        throw new SavingsUnavailableError({
            message: 'The network fee increased; request a new withdrawal quote',
        });
    }
    const destinationBalance = async () => {
        const balance = await platformWalletManager.getAssetBalance({
            userId: 'savings-hot-wallet',
            assetId: destination.destinationUsdc.listItemId,
        });
        return String(balance.balance);
    };
    let confirmed;
    try {
        confirmed = await savingsLedgerService.confirmWithdrawal({
            withdrawalId: input.withdrawalId,
            userId: input.userId,
            liquidityDeadlineAt: new Date(Date.now() + WITHDRAWAL_LIQUIDITY_TTL_MS).toISOString(),
            reservationAmountUsdc: grossWithdrawalUsdc,
            getAvailableDestinationUsdc: destinationBalance,
        });
    } catch (error) {
        // The reservation transaction has rolled back; alert outside its locks.
        if (error instanceof SavingsInvariantError && error.treasuryShortage) {
            const { sendSavingsTreasuryShortageAlert } = await import('@/app/alerts/savings');
            await sendSavingsTreasuryShortageAlert({
                ...error.treasuryShortage,
                withdrawalId: input.withdrawalId,
            });
        }
        if (typeof error === 'object' && error && '_tag' in error && 'message' in error) {
            throw new SavingsUnavailableError({ message: String(error.message) });
        }
        throw new SavingsUnavailableError({
            message: 'Another confirmed savings operation is already processing',
        });
    }
    if (confirmed.newlyConfirmed) {
        await enqueueSavingsStage('withdrawal-liquidity', input.withdrawalId, 0);
    }
    return {
        withdrawalId: input.withdrawalId,
        status: confirmed.withdrawal.status,
        duplicate: !confirmed.newlyConfirmed,
        expired: confirmed.expired,
    } as const;
};

export const cancelWithdrawal = async (raw: unknown) => {
    const input = WithdrawalRequestSchema.parse(raw);
    const withdrawal = await savingsLedgerService.cancelWithdrawal(
        input.withdrawalId,
        input.userId
    );
    return {
        withdrawalId: input.withdrawalId,
        status: withdrawal?.status ?? 'not_found',
    } as const;
};

export const acknowledgeWithdrawalNotification = async (withdrawalId: string) =>
    savingsLedgerService.markWithdrawalNotificationSent(withdrawalId);

export const getBalance = async (raw: unknown) => {
    const input = BalanceRequestSchema.parse(raw);
    if (!env.BLEND_POOL_ID) {
        throw new SavingsUnavailableError({ message: 'Blend pool is not configured' });
    }
    const account = await savingsLedgerService.getAccountForUser(input.userId, env.BLEND_POOL_ID);
    if (!account?.stellarAddress) {
        return {
            principalUsdc: '0.0000000',
            currentBalanceUsdc: '0.0000000',
            yieldUsdc: '0.0000000',
        };
    }
    const [principal, position] = await Promise.all([
        savingsLedgerService.principalForAccount(account.id),
        poolPositionService.getPosition(account.stellarAddress),
    ]);
    return {
        principalUsdc: principal,
        currentBalanceUsdc: position.currentBalanceUsdc,
        yieldUsdc: new Decimal(position.currentBalanceUsdc).minus(principal).toFixed(7),
        currentApy: position.apy,
    };
};

export const handleProviderEvent = async (event: SavingsProviderEvent) => {
    if (event.reference.startsWith(SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX)) {
        const succeeded = event.type.endsWith('.success');
        const result = await savingsLedgerService.handleWithdrawalPayoutEvent({
            reference: event.reference,
            succeeded,
            providerTransactionId: event.providerTransactionId,
            txHash: event.txHash,
            failureReason: event.failureReason,
        });
        if (result && !succeeded && !result.duplicate) {
            const retry = await savingsLedgerService.createWithdrawalPayoutAttempt(
                result.withdrawalId
            );
            if (retry) {
                await enqueueSavingsStage(
                    'withdrawal-payout',
                    result.withdrawalId,
                    retry.attemptIndex
                );
            }
        }
        const completed = result?.completed
            ? await savingsLedgerService.getWithdrawal(result.withdrawalId)
            : null;
        return {
            handled: Boolean(result),
            result,
            notification: null,
            withdrawalNotification: completed
                ? {
                      withdrawalId: completed.withdrawal.id,
                      userId: completed.account.userId,
                      amountUsdc: result?.amountUsdc ?? completed.withdrawal.payoutAmountUsdc,
                      mode: completed.withdrawal.mode,
                      feeUsdc: completed.withdrawal.chargedFeeUsdc,
                      destinationChain: completed.withdrawal.destinationChain,
                  }
                : null,
            withdrawalFailureNotification: null,
            depositFailureNotification: null,
        } as const;
    }
    if (event.reference.startsWith(SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX)) {
        const succeeded = event.type.endsWith('.success');
        const result = await savingsLedgerService.handleWithdrawalSweepEvent({
            reference: event.reference,
            succeeded,
            providerTransactionId: event.providerTransactionId,
            txHash: event.txHash,
            failureReason: event.failureReason,
        });
        if (result?.payoutPending) {
            const payout = await savingsLedgerService.createWithdrawalPayoutAttempt(
                result.withdrawalId
            );
            if (payout) {
                await enqueueSavingsStage(
                    'withdrawal-payout',
                    result.withdrawalId,
                    payout.attemptIndex
                );
            }
        } else if (result && !succeeded && !result.duplicate) {
            const retry = await savingsLedgerService.createWithdrawalSweepAttempt(
                result.withdrawalId
            );
            if (retry) {
                await enqueueSavingsStage(
                    'withdrawal-sweep',
                    result.withdrawalId,
                    retry.attemptIndex
                );
            }
        }
        return {
            handled: Boolean(result),
            result,
            notification: null,
            withdrawalNotification: null,
            withdrawalFailureNotification: null,
            depositFailureNotification: null,
        } as const;
    }
    if (event.reference.startsWith(SAVINGS_WITHDRAWAL_FEE_REFERENCE_PREFIX)) {
        const succeeded = event.type.endsWith('.success');
        const result = await savingsLedgerService.handleWithdrawalFeeEvent({
            reference: event.reference,
            succeeded,
            providerTransactionId: event.providerTransactionId,
            txHash: event.txHash,
            failureReason: event.failureReason,
        });
        const completed = result?.completed
            ? await savingsLedgerService.getWithdrawal(result.withdrawalId)
            : null;
        if (result && !succeeded && !result.duplicate) {
            const retry = await savingsLedgerService.createWithdrawalFeeAttempt(
                result.withdrawalId
            );
            if (retry && retry.attemptIndex < 5) {
                await enqueueSavingsStage(
                    'withdrawal-fee',
                    result.withdrawalId,
                    retry.attemptIndex
                );
            }
        }
        return {
            handled: Boolean(result),
            result,
            notification: null,
            withdrawalNotification: completed
                ? {
                      withdrawalId: completed.withdrawal.id,
                      userId: completed.account.userId,
                      amountUsdc: result?.amountUsdc ?? null,
                      mode: result?.mode ?? completed.withdrawal.mode,
                      feeUsdc: result?.feeUsdc ?? completed.withdrawal.chargedFeeUsdc,
                  }
                : null,
            withdrawalFailureNotification: null,
            depositFailureNotification: null,
        } as const;
    }
    if (event.reference.startsWith(SAVINGS_UNSTAKE_REFERENCE_PREFIX)) {
        const succeeded = event.type.endsWith('.success');
        const result = await savingsLedgerService.handleUnstakeEvent({
            reference: event.reference,
            succeeded,
            providerTransactionId: event.providerTransactionId,
            txHash: event.txHash,
            failureReason: event.failureReason,
        });
        if (result?.feeCollectionPending) {
            const feeAttempt = await savingsLedgerService.createWithdrawalFeeAttempt(
                result.withdrawalId
            );
            if (feeAttempt) {
                await enqueueSavingsStage(
                    'withdrawal-fee',
                    result.withdrawalId,
                    feeAttempt.attemptIndex
                );
            }
        }
        if (result?.sweepPending) {
            const sweep = await savingsLedgerService.createWithdrawalSweepAttempt(
                result.withdrawalId
            );
            if (sweep) {
                await enqueueSavingsStage(
                    'withdrawal-sweep',
                    result.withdrawalId,
                    sweep.attemptIndex
                );
            }
        }
        const completed = result?.completed
            ? await savingsLedgerService.getWithdrawal(result.withdrawalId)
            : null;
        const failed =
            result && !succeeded && !result.duplicate
                ? await savingsLedgerService.getWithdrawal(result.withdrawalId)
                : null;
        return {
            handled: Boolean(result),
            result,
            notification: null,
            withdrawalNotification: completed
                ? {
                      withdrawalId: completed.withdrawal.id,
                      userId: completed.account.userId,
                      amountUsdc: result?.amountUsdc ?? null,
                      mode: result?.mode ?? completed.withdrawal.mode,
                  }
                : null,
            withdrawalFailureNotification: failed
                ? {
                      withdrawalId: failed.withdrawal.id,
                      userId: failed.account.userId,
                      text: 'Your Blend withdrawal failed before funds left savings. Please try again or contact support.',
                  }
                : null,
            depositFailureNotification: null,
        } as const;
    }
    const stage = event.reference.startsWith(SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX)
        ? 'source-debit'
        : event.reference.startsWith(SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX)
          ? 'stellar-credit'
          : event.reference.startsWith(SAVINGS_STAKE_REFERENCE_PREFIX)
            ? 'stake'
            : null;
    if (!stage) return { handled: false } as const;
    const succeeded = event.type.endsWith('.success');
    const result = await savingsLedgerService.handleAttemptEvent({
        stage,
        reference: event.reference,
        succeeded,
        providerTransactionId: event.providerTransactionId,
        txHash: event.txHash,
        failureReason: event.failureReason,
    });
    if (result && succeeded && !result.duplicate) {
        if (stage === 'source-debit') await enqueueSavingsStage('readiness', result.operationId, 0);
        if (stage === 'stellar-credit') await enqueueSavingsStage('stake', result.operationId, 0);
    }
    const completed =
        stage === 'stake' && succeeded && result && !result.duplicate
            ? await savingsLedgerService.getOperation(result.operationId)
            : null;
    const failed =
        result && !succeeded && !result.duplicate
            ? await savingsLedgerService.getOperation(result.operationId)
            : null;
    return {
        handled: Boolean(result),
        result,
        notification: completed
            ? { userId: completed.account.userId, amountUsdc: completed.operation.amountUsdc }
            : null,
        withdrawalNotification: null,
        withdrawalFailureNotification: null,
        depositFailureNotification: failed
            ? buildDepositFailureNotification({
                  operationId: failed.operation.id,
                  userId: failed.account.userId,
                  stage,
                  reason: event.failureReason ?? 'provider reported failure',
              })
            : null,
    } as const;
};

// Runtime-only imports keep the ESM Stellar/Blend packages out of Jest suites
// that merely load WhatsApp routing code.
export const createSavingsWorkers = async (connection?: import('bullmq').ConnectionOptions) =>
    (await import('@/fx/savings/queue/worker')).createSavingsWorkers(connection);

export const runSavingsReconciliation = async () =>
    (
        await import('@/fx/savings/reconciliation/SavingsReconciliationJob')
    ).runSavingsReconciliation();
