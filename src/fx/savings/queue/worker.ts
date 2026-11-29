import { Worker, type ConnectionOptions, type Job } from 'bullmq';
import { Effect, Layer } from 'effect';
import Decimal from 'decimal.js';
import { and, eq } from 'drizzle-orm';
import { computeDepositReady } from '@/app/AzzaWalletManager/providers/blockradar/deposit-readiness';
import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { getBlockradarAssetId } from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import { BlockradarMasterWalletApiClientError } from '@/app/Blockradar/errors';
import { normalizeNetworkForDb } from '@/app/WalletManagement/WalletActivationService';
import { connectionConfig } from '@/background-processing/redis-connection-config';
import { QueueNames, type SavingsOperationQueueInput } from '@/background-processing/types';
import {
    SAVINGS_STAKE_REFERENCE_PREFIX,
    SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX,
    SAVINGS_WALLET_DEACTIVATION_REASON,
    SAVINGS_WALLET_READINESS_ACTIVATION_REASON,
} from '@/constants/strings';
import env from '@/constants/env';
import { db } from '@/db/drizzle';
import { savingsSourceDebitAttempts, savingsStakeAttempts } from '@/db/schema/savings';
import { userBlockradarWallet, walletActivationLog } from '@/db/schema/wallet';
import { savingsLedgerService } from '@/fx/savings/domain/SavingsLedgerService';
import { prepareSavingsWallet } from '@/fx/savings/domain/savings-wallet-lifecycle';
import { utilizationGuardService } from '@/fx/savings/domain/UtilizationGuardService';
import { poolPositionService } from '@/fx/savings/domain/PoolPositionService';
import { isWithdrawalFeeWithinCap } from '@/fx/savings/domain/withdrawal-calculations';
import {
    calculateSavingsFeeQuote,
    calculateInventoryWithdrawalFeeQuote,
    calculateWithdrawalFeeQuote,
    parsePositiveFeeCap,
    requireFeePayerXlm,
    requireSavingsFeePayer,
    sponsoredFeeForInnerTransaction,
} from '@/fx/savings/domain/SavingsFeeService';
import { BlendV2Service, SorobanRpcClientLive } from '@/fx/savings/integrations/BlendV2Service';
import {
    StellarSigningClientLive,
    StellarSigningService,
} from '@/fx/savings/integrations/StellarSigningService';
import { buildSponsoredEnvelope } from '@/fx/savings/integrations/StellarFeeSponsorshipService';
import { buildStellarUsdcTransfer } from '@/fx/savings/integrations/StellarTransferService';
import {
    enqueueSavingsStage,
    SAVINGS_READINESS_RECHECK_DELAY_MS,
    SAVINGS_WITHDRAWAL_LIQUIDITY_RECHECK_DELAY_MS,
} from '@/fx/savings/queue/integration';
import { handleWithdrawalLiquidityTimeout } from '@/fx/savings/queue/liquidity-timeout';
import { buildDepositFailureNotification } from '@/fx/savings/shared/deposit-failure';
import azzaWalletManager from '@/runtime/wallet';
import platformWalletManager, { getPlatformAddressId } from '@/runtime/platform-wallets';

const runBlend = <A, E>(effect: Effect.Effect<A, E, BlendV2Service>) =>
    Effect.runPromise(
        effect.pipe(
            Effect.provide(BlendV2Service.Default),
            Effect.provide(SorobanRpcClientLive)
        ) as Effect.Effect<A, E, never>
    );

const runSigning = <A, E>(effect: Effect.Effect<A, E, StellarSigningService>) =>
    Effect.runPromise(
        effect.pipe(
            Effect.provide(StellarSigningService.Default),
            Effect.provide(StellarSigningClientLive)
        ) as Effect.Effect<A, E, never>
    );

type SavingsWallet = typeof userBlockradarWallet.$inferSelect;

const persistWalletActive = async (wallet: SavingsWallet, userId: string) => {
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
        await tx
            .update(userBlockradarWallet)
            .set({
                isActive: true,
                deactivatedAt: null,
                deactivationReason: null,
                updatedAt: now,
            })
            .where(eq(userBlockradarWallet.id, wallet.id));
        await tx.insert(walletActivationLog).values({
            walletId: wallet.id,
            userId,
            action: 'reactivate',
            reason: SAVINGS_WALLET_READINESS_ACTIVATION_REASON,
            blockchainNetwork: wallet.blockchainNetwork,
        });
    });
};

const persistWalletDeactivated = async (wallet: SavingsWallet, userId: string) => {
    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
        await tx
            .update(userBlockradarWallet)
            .set({
                isActive: false,
                deactivatedAt: now,
                deactivationReason: SAVINGS_WALLET_DEACTIVATION_REASON,
                updatedAt: now,
            })
            .where(eq(userBlockradarWallet.id, wallet.id));
        await tx.insert(walletActivationLog).values({
            walletId: wallet.id,
            userId,
            action: 'deactivate',
            reason: SAVINGS_WALLET_DEACTIVATION_REASON,
            blockchainNetwork: wallet.blockchainNetwork,
        });
    });
};

const getSavingsWallet = async (addressId: string) => {
    const [wallet] = await db
        .select()
        .from(userBlockradarWallet)
        .where(eq(userBlockradarWallet.addressId, addressId))
        .limit(1);
    return wallet ?? null;
};

const ensureWalletDeactivated = async (wallet: SavingsWallet, userId: string) => {
    const client = getMasterWalletClient('Stellar');
    const remote = await client.getAddress(wallet.addressId, { bypassCache: true });
    if (remote.isActive) await client.updateAddress(wallet.addressId, { isActive: false });
    if (wallet.isActive || wallet.deactivationReason !== SAVINGS_WALLET_DEACTIVATION_REASON) {
        await persistWalletDeactivated(wallet, userId);
    }
};

const submitSponsored = async (input: {
    userAddressId: string;
    feePayerWalletId: string;
    feePayerAddress: string;
    transactionXdr: string;
    reference: string;
    maxFeeXlm: string;
    metadata: Readonly<Record<string, unknown>>;
}) => {
    const feePayer = await requireSavingsFeePayer();
    if (
        feePayer.walletId !== input.feePayerWalletId ||
        feePayer.address !== input.feePayerAddress
    ) {
        throw new Error('The configured Stellar master fee payer changed after confirmation');
    }
    const inner = await runSigning(
        Effect.flatMap(StellarSigningService, (service) =>
            service.signOnly({
                addressId: input.userAddressId,
                transactionXdr: input.transactionXdr,
                reference: `inner-signature-${input.reference}`,
                metadata: { ...input.metadata, savingsSigningRole: 'inner-user' },
            })
        )
    );
    if (!inner.signedTransaction) {
        throw new Error('Blockradar did not return the signed inner Stellar transaction');
    }
    const sponsored = buildSponsoredEnvelope({
        signedInnerTransactionXdr: inner.signedTransaction,
        feePayerAddress: input.feePayerAddress,
    });
    if (new Decimal(sponsored.networkFeeXlm).gt(input.maxFeeXlm)) {
        throw new Error('Sponsored Stellar transaction exceeds the authorized XLM fee cap');
    }
    await requireFeePayerXlm(sponsored.networkFeeXlm);
    return runSigning(
        Effect.flatMap(StellarSigningService, (service) =>
            service.signMasterAndBroadcast({
                transactionXdr: sponsored.transactionXdr,
                reference: input.reference,
                metadata: { ...input.metadata, savingsSigningRole: 'outer-fee-payer' },
            })
        )
    );
};

const terminalDepositFailure = (
    userId: string,
    operationId: string,
    stage: 'stellar-credit' | 'stake',
    reason: string
) => {
    const failure = buildDepositFailureNotification({ operationId, userId, stage, reason });
    return {
        failed: true,
        terminalNotification: { userId: failure.userId, text: failure.text },
        supportAlert: failure.supportAlert,
    };
};

export const processSourceDebit = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getOperation(job.data.operationId);
    const attempt = await savingsLedgerService.getAttempt(
        'source-debit',
        job.data.operationId,
        job.data.attemptIndex
    );
    if (!row || !attempt || attempt.status !== 'created') {
        return { skipped: true };
    }
    const [sourceWallet] = await db
        .select()
        .from(userBlockradarWallet)
        .where(
            and(
                eq(userBlockradarWallet.userId, row.account.userId),
                eq(
                    userBlockradarWallet.blockchainNetwork,
                    normalizeNetworkForDb(row.operation.sourceChain)
                )
            )
        )
        .limit(1);
    if (!sourceWallet) throw new Error('The savings source wallet is unavailable');
    const recipient =
        row.operation.fundingRoute === 'stellar_direct'
            ? row.operation.feePayerAddress
            : row.operation.sourceTreasuryAddress;
    if (!recipient || !row.operation.chargedFeeUsdc) {
        throw new Error('Savings fee collection is not configured for this operation');
    }
    const debitAmount =
        row.operation.fundingRoute === 'stellar_direct'
            ? row.operation.chargedFeeUsdc
            : new Decimal(row.operation.amountUsdc).plus(row.operation.chargedFeeUsdc).toFixed(7);
    let result;
    try {
        result = await getMasterWalletClient(
            row.operation.sourceChain as Parameters<typeof getMasterWalletClient>[0]
        ).withdraw(sourceWallet.addressId, {
            assetId: getBlockradarAssetId(row.operation.sourceAssetId),
            amount: debitAmount,
            address: recipient,
            reference: attempt.reference,
            metadata: { savingsOperationId: row.operation.id, savingsStage: 'source-debit' },
        });
    } catch (error) {
        await savingsLedgerService.markAttemptSubmitted('source-debit', attempt.id, '', null, true);
        throw error;
    }
    await savingsLedgerService.markAttemptSubmitted(
        'source-debit',
        attempt.id,
        result.id,
        result.hash ?? null
    );
    if (result.status !== 'PENDING') {
        await savingsLedgerService.handleAttemptEvent({
            stage: 'source-debit',
            reference: attempt.reference,
            succeeded: result.status === 'SUCCESS',
            providerTransactionId: result.id,
            txHash: result.hash ?? null,
            failureReason: result.status === 'FAILED' ? 'Provider rejected source debit' : null,
        });
        if (result.status === 'SUCCESS') {
            await enqueueSavingsStage('readiness', row.operation.id, 0);
        }
    }
    return { submitted: true, providerTransactionId: result.id };
};

export const processReadiness = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getOperation(job.data.operationId);
    if (!row || !['address_preparation_pending', 'source_debited'].includes(row.operation.status)) {
        return { skipped: true };
    }

    const client = getMasterWalletClient('Stellar');
    let [wallet] = await db
        .select()
        .from(userBlockradarWallet)
        .where(
            and(
                eq(userBlockradarWallet.userId, row.account.userId),
                eq(userBlockradarWallet.blockchainNetwork, 'STELLAR')
            )
        )
        .limit(1);
    if (!wallet) {
        // Use the wallet manager's public retrieval path only after the direct DB lookup
        // proves that no Stellar wallet row exists. All later savings reads use the stored row.
        await azzaWalletManager.getUserWallet(row.account.userId, 'Stellar');
        [wallet] = await db
            .select()
            .from(userBlockradarWallet)
            .where(
                and(
                    eq(userBlockradarWallet.userId, row.account.userId),
                    eq(userBlockradarWallet.blockchainNetwork, 'STELLAR')
                )
            )
            .limit(1);
    }
    if (!wallet) throw new Error("The user's Stellar address provisioning is incomplete");
    const stellarWallet = wallet;
    if (
        row.operation.fundingRoute === 'stellar_direct' &&
        row.account.stellarAddress &&
        row.account.stellarAddress !== stellarWallet.address
    ) {
        throw new Error('Direct Stellar source does not match the savings position address');
    }

    const remote = await client.getAddress(stellarWallet.addressId, { bypassCache: true });
    const readiness = await prepareSavingsWallet(
        {
            localIsActive: stellarWallet.isActive,
            localDeactivationReason: stellarWallet.deactivationReason,
            remoteIsActive: remote.isActive,
            depositReady: computeDepositReady('Stellar', remote.configurations),
        },
        {
            setRemoteActive: async (isActive) => {
                await client.updateAddress(stellarWallet.addressId, { isActive });
            },
            persistActive: async () => {
                await persistWalletActive(stellarWallet, row.account.userId);
            },
            persistDeactivated: async () => {
                await persistWalletDeactivated(stellarWallet, row.account.userId);
            },
        },
        SAVINGS_WALLET_DEACTIVATION_REASON
    );
    if (readiness === 'recheck') {
        await enqueueSavingsStage('readiness', row.operation.id, job.data.attemptIndex + 1, {
            delayMs: SAVINGS_READINESS_RECHECK_DELAY_MS,
        });
        return { ready: false, recheckScheduled: true };
    }
    await savingsLedgerService.setAccountAddress(
        row.account.id,
        stellarWallet.addressId,
        stellarWallet.address
    );
    if (row.operation.fundingRoute === 'stellar_direct') {
        const transitioned = await savingsLedgerService.transition(
            row.operation.id,
            'address_preparation_pending',
            'stake_pending'
        );
        if (!transitioned) return { skipped: true };
        const attempt = await savingsLedgerService.createAttempt(
            savingsStakeAttempts,
            row.operation.id,
            SAVINGS_STAKE_REFERENCE_PREFIX
        );
        await enqueueSavingsStage('stake', row.operation.id, attempt.attemptIndex);
        return { ready: true, direct: true };
    }

    const transitioned = await savingsLedgerService.transition(
        row.operation.id,
        'source_debited',
        'stellar_credit_pending'
    );
    if (!transitioned) return { skipped: true };
    const attempt = await savingsLedgerService.createAttempt(
        (await import('@/db/schema/savings')).savingsStellarCreditAttempts,
        row.operation.id,
        SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX
    );
    await enqueueSavingsStage('stellar-credit', row.operation.id, attempt.attemptIndex);
    return { ready: true, direct: false };
};

export const processStellarCredit = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getOperation(job.data.operationId);
    const attempt = await savingsLedgerService.getAttempt(
        'stellar-credit',
        job.data.operationId,
        job.data.attemptIndex
    );
    if (
        !row?.account.stellarAddress ||
        row.operation.fundingRoute !== 'inventory' ||
        !attempt ||
        attempt.status !== 'created'
    ) {
        return { skipped: true };
    }
    if (!row.account.stellarAddressId) {
        throw new Error("The user's Stellar address ID is unavailable");
    }
    const wallet = await getSavingsWallet(row.account.stellarAddressId);
    if (!wallet) throw new Error("The user's Stellar wallet record is unavailable");
    await ensureWalletDeactivated(wallet, row.account.userId);
    const asset = azzaWalletManager.searchAssets({ network: 'Stellar', tokenName: 'USDC' })[0];
    if (!asset) throw new Error('Stellar USDC is not configured');
    let result;
    try {
        result = await platformWalletManager.withdrawAsset({
            userId: 'savings-hot-wallet',
            assetId: asset.listItemId,
            amount: row.operation.amountUsdc,
            recipient: row.account.stellarAddress,
            reference: attempt.reference,
            metadata: { savingsOperationId: row.operation.id, savingsStage: 'stellar-credit' },
        });
    } catch (error) {
        await savingsLedgerService.markAttemptSubmitted(
            'stellar-credit',
            attempt.id,
            '',
            null,
            true
        );
        throw error;
    }
    await savingsLedgerService.markAttemptSubmitted(
        'stellar-credit',
        attempt.id,
        result.id,
        result.hash ?? null
    );
    if (result.status !== 'PENDING') {
        await savingsLedgerService.handleAttemptEvent({
            stage: 'stellar-credit',
            reference: attempt.reference,
            succeeded: result.status === 'SUCCESS',
            providerTransactionId: result.id,
            txHash: result.hash ?? null,
            failureReason: result.status === 'FAILED' ? 'Provider rejected Stellar credit' : null,
        });
        if (result.status === 'SUCCESS') {
            await enqueueSavingsStage('stake', row.operation.id, 0);
        }
        if (result.status === 'FAILED') {
            return terminalDepositFailure(
                row.account.userId,
                row.operation.id,
                'stellar-credit',
                'provider rejected Stellar credit'
            );
        }
    }
    return { submitted: true, status: result.status };
};

export const processStake = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getOperation(job.data.operationId);
    if (!row?.account.stellarAddress || !row.account.stellarAddressId) return { skipped: true };
    const wallet = await getSavingsWallet(row.account.stellarAddressId);
    if (!wallet) throw new Error("The user's Stellar wallet record is unavailable");
    await ensureWalletDeactivated(wallet, row.account.userId);
    if (row.operation.status === 'stellar_credited') {
        await savingsLedgerService.transition(
            row.operation.id,
            'stellar_credited',
            'stake_pending'
        );
    }
    let attempt = await savingsLedgerService.getAttempt(
        'stake',
        row.operation.id,
        job.data.attemptIndex
    );
    if (!attempt) {
        attempt = await savingsLedgerService.createAttempt(
            (await import('@/db/schema/savings')).savingsStakeAttempts,
            row.operation.id,
            SAVINGS_STAKE_REFERENCE_PREFIX
        );
    }
    if (attempt.status !== 'created') return { skipped: true };

    const assembled = await runBlend(
        Effect.flatMap(BlendV2Service, (service) =>
            service.buildSupplyRequest({
                stellarAddress: row.account.stellarAddress!,
                amountUsdc: row.operation.amountUsdc,
            })
        )
    );
    const sponsoredFeeXlm = sponsoredFeeForInnerTransaction(assembled.networkFeeXlm);
    const depositFeeCap = parsePositiveFeeCap(
        env.BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM,
        'Blend savings deposit fee cap'
    );
    if (new Decimal(sponsoredFeeXlm).gt(depositFeeCap)) {
        throw new Error(
            `Blend stake fee exceeds the authorized maximum for savings operation ${row.operation.id}`
        );
    }
    try {
        const submitted = await submitSponsored({
            userAddressId: row.account.stellarAddressId!,
            feePayerWalletId: row.operation.feePayerWalletId,
            feePayerAddress: row.operation.feePayerAddress,
            transactionXdr: assembled.transactionXdr,
            reference: attempt!.reference,
            maxFeeXlm: depositFeeCap,
            metadata: { savingsOperationId: row.operation.id, savingsStage: 'stake' },
        });
        await savingsLedgerService.markAttemptSubmitted(
            'stake',
            attempt.id,
            submitted.providerTransactionId,
            submitted.txHash
        );
        return { submitted: true, status: submitted.status };
    } catch (error) {
        const tag = typeof error === 'object' && error && '_tag' in error ? error._tag : null;
        if (tag === 'SigningSubmissionUncertainError') {
            await savingsLedgerService.markAttemptSubmitted('stake', attempt.id, '', null, true);
            return { submitted: true, reconciling: true };
        } else if (tag === 'SigningFailedError' || tag === 'StaleSequenceError') {
            const retryableStaleSequence = tag === 'StaleSequenceError' && attempt.attemptIndex < 4;
            await savingsLedgerService.handleAttemptEvent({
                stage: 'stake',
                reference: attempt.reference,
                succeeded: false,
                providerTransactionId: '',
                txHash: null,
                failureReason: String(tag),
                terminalFailure: !retryableStaleSequence,
            });
            if (retryableStaleSequence) {
                const retry = await savingsLedgerService.createAttempt(
                    (await import('@/db/schema/savings')).savingsStakeAttempts,
                    row.operation.id,
                    SAVINGS_STAKE_REFERENCE_PREFIX
                );
                await enqueueSavingsStage('stake', row.operation.id, retry.attemptIndex);
                return { submitted: false, rebuiltWithFreshSequence: true };
            }
            return terminalDepositFailure(
                row.account.userId,
                row.operation.id,
                'stake',
                String(tag)
            );
        }
        throw error;
    }
};

export const processWithdrawalLiquidity = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getWithdrawal(job.data.operationId);
    if (!row) return { skipped: true };
    const timeout = await handleWithdrawalLiquidityTimeout(
        {
            withdrawalId: row.withdrawal.id,
            userId: row.account.userId,
            status: row.withdrawal.status,
            liquidityDeadlineAt: row.withdrawal.liquidityDeadlineAt,
        },
        {
            expireWithdrawal: (withdrawalId) =>
                savingsLedgerService.expireLiquidityWithdrawal(withdrawalId),
        }
    );
    if (timeout) return timeout;
    if (row.withdrawal.status !== 'liquidity_pending') return { skipped: true };

    const guard = await utilizationGuardService.check();
    if (guard.delayed) {
        await enqueueSavingsStage(
            'withdrawal-liquidity',
            row.withdrawal.id,
            job.data.attemptIndex + 1,
            { delayMs: SAVINGS_WITHDRAWAL_LIQUIDITY_RECHECK_DELAY_MS }
        );
        return { delayed: true, utilization: guard.utilization };
    }
    if (!row.account.stellarAddress) {
        await savingsLedgerService.failWithdrawal(
            row.withdrawal.id,
            'The savings Stellar address is unavailable'
        );
        return {
            failed: true,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: 'Your Blend withdrawal could not start because the Stellar wallet record is unavailable. No funds moved; please contact support.',
            },
            supportAlert: `Blend withdrawal ${row.withdrawal.id} failed: Stellar wallet record unavailable`,
        };
    }
    const position = await poolPositionService.getPosition(row.account.stellarAddress);
    if (
        row.withdrawal.mode === 'partial' &&
        new Decimal(row.withdrawal.amountUsdc!).gt(position.currentBalanceUsdc)
    ) {
        await savingsLedgerService.failWithdrawal(
            row.withdrawal.id,
            'The requested amount exceeds the current Blend position'
        );
        return {
            failed: true,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: 'Your Blend balance changed and can no longer cover that withdrawal. No funds moved; request a new amount.',
            },
        };
    }
    if (new Decimal(position.currentBalanceUsdc).lte(0)) {
        await savingsLedgerService.failWithdrawal(row.withdrawal.id, 'The Blend position is empty');
        return { failed: true };
    }
    const attempt = await savingsLedgerService.createUnstakeAttempt(
        row.withdrawal.id,
        position.currentBalanceUsdc
    );
    if (!attempt) return { skipped: true };
    await enqueueSavingsStage('unstake', row.withdrawal.id, attempt.attemptIndex);
    return { ready: true, attemptIndex: attempt.attemptIndex };
};

export const processUnstake = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getWithdrawal(job.data.operationId);
    const attempt = await savingsLedgerService.getUnstakeAttempt(
        job.data.operationId,
        job.data.attemptIndex
    );
    if (
        !row?.account.stellarAddress ||
        !row.account.stellarAddressId ||
        row.withdrawal.status !== 'unstake_pending' ||
        !attempt ||
        attempt.status !== 'created'
    ) {
        return { skipped: true };
    }
    const wallet = await getSavingsWallet(row.account.stellarAddressId);
    if (!wallet) {
        await savingsLedgerService.failUnstakeAttemptForRetry(
            attempt.id,
            'The Stellar wallet record is unavailable'
        );
        await savingsLedgerService.failWithdrawal(
            row.withdrawal.id,
            'The Stellar wallet record is unavailable'
        );
        return {
            failed: true,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: 'Your Blend withdrawal could not start because the Stellar wallet record is unavailable. No funds moved; please contact support.',
            },
            supportAlert: `Blend withdrawal ${row.withdrawal.id} failed: Stellar wallet record unavailable`,
        };
    }
    await ensureWalletDeactivated(wallet, row.account.userId);

    let assembled;
    try {
        assembled = await runBlend(
            Effect.flatMap(BlendV2Service, (service) =>
                service.buildWithdrawRequest({
                    stellarAddress: row.account.stellarAddress!,
                    mode: row.withdrawal.mode,
                    amountUsdc: row.withdrawal.amountUsdc ?? undefined,
                })
            )
        );
    } catch (error) {
        const tag = typeof error === 'object' && error && '_tag' in error ? error._tag : null;
        await savingsLedgerService.failUnstakeAttemptForRetry(
            attempt.id,
            tag === 'BlendWithdrawalLiquidityError'
                ? 'Blend liquidity is temporarily unavailable'
                : 'Unable to build Blend withdrawal'
        );
        if (tag === 'BlendWithdrawalLiquidityError') {
            await savingsLedgerService.deferWithdrawalForLiquidity(row.withdrawal.id);
            await enqueueSavingsStage(
                'withdrawal-liquidity',
                row.withdrawal.id,
                job.data.attemptIndex + 1,
                { delayMs: SAVINGS_WITHDRAWAL_LIQUIDITY_RECHECK_DELAY_MS }
            );
            return { delayed: true };
        }
        await savingsLedgerService.failWithdrawal(
            row.withdrawal.id,
            error instanceof Error ? error.message : 'Unable to build Blend withdrawal'
        );
        return {
            failed: true,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: 'Your Blend withdrawal failed before funds moved. Please try again or contact support.',
            },
            supportAlert: `Blend withdrawal ${row.withdrawal.id} failed while building or simulating the contract request`,
        };
    }

    const sponsoredFeeXlm = sponsoredFeeForInnerTransaction(assembled.networkFeeXlm);
    if (!isWithdrawalFeeWithinCap(sponsoredFeeXlm, row.withdrawal.maxNetworkFeeXlm)) {
        await savingsLedgerService.failUnstakeAttemptForRetry(
            attempt.id,
            'The assembled fee exceeds the authorized cap'
        );
        await savingsLedgerService.failWithdrawal(
            row.withdrawal.id,
            'The Blend withdrawal fee exceeds the authorized cap'
        );
        return {
            failed: true,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: 'The Blend network fee exceeded the amount you authorized. No funds moved; request a new withdrawal quote.',
            },
            supportAlert: `Blend withdrawal ${row.withdrawal.id} exceeded its authorized XLM fee cap`,
        };
    }
    let feeQuote;
    if (row.withdrawal.destinationChain) {
        const destinationChain = row.withdrawal.destinationChain as 'Base' | 'Solana';
        if (!row.withdrawal.destinationAddress || !row.withdrawal.payoutTreasuryAddressId) {
            throw new Error('Withdrawal destination configuration is incomplete');
        }
        const destinationAsset = azzaWalletManager.searchAssets({
            network: destinationChain,
            tokenName: 'USDC',
        })[0];
        if (!destinationAsset) throw new Error('Destination USDC is not configured');
        const payoutFee = await getMasterWalletClient(destinationChain).getWithdrawNetworkFee(
            row.withdrawal.payoutTreasuryAddressId,
            {
                amount:
                    row.withdrawal.mode === 'full'
                        ? attempt.positionBalanceBeforeUsdc
                        : row.withdrawal.amountUsdc!,
                address: row.withdrawal.destinationAddress,
                assetId: getBlockradarAssetId(destinationAsset.listItemId),
            }
        );
        feeQuote = await calculateInventoryWithdrawalFeeQuote({
            blendFeeXlm: sponsoredFeeXlm,
            sweepFeeXlm: sponsoredFeeForInnerTransaction('0.0000100'),
            destinationTransferFeeUsd: payoutFee.networkFeeInUSD,
        });
    } else {
        feeQuote = await calculateWithdrawalFeeQuote({
            blendFeeXlm: sponsoredFeeXlm,
            userAddressId: row.account.stellarAddressId,
            feePayerAddress: row.withdrawal.feePayerAddress,
        });
    }
    if (new Decimal(feeQuote.estimatedFeeUsdc).gt(row.withdrawal.maxFeeUsdc)) {
        await savingsLedgerService.failUnstakeAttemptForRetry(
            attempt.id,
            'The USDC fee exceeds the authorized cap'
        );
        await savingsLedgerService.failWithdrawal(
            row.withdrawal.id,
            'The Blend withdrawal USDC fee exceeds the authorized cap'
        );
        return {
            failed: true,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: 'The Blend network fee exceeded the USDC amount you authorized. No savings funds moved; request a new withdrawal quote.',
            },
            supportAlert: `Blend withdrawal ${row.withdrawal.id} exceeded its authorized USDC fee cap`,
        };
    }
    const feeCharge = await savingsLedgerService.setWithdrawalFeeCharge(
        row.withdrawal.id,
        feeQuote.estimatedFeeUsdc
    );
    if (!feeCharge) throw new Error('Unable to persist the authorized withdrawal fee');

    try {
        const submitted = await submitSponsored({
            userAddressId: row.account.stellarAddressId!,
            feePayerWalletId: row.withdrawal.feePayerWalletId,
            feePayerAddress: row.withdrawal.feePayerAddress,
            transactionXdr: assembled.transactionXdr,
            reference: attempt.reference,
            maxFeeXlm: row.withdrawal.maxNetworkFeeXlm,
            metadata: {
                savingsWithdrawalId: row.withdrawal.id,
                savingsStage: 'unstake',
            },
        });
        await savingsLedgerService.markUnstakeAttemptSubmitted(
            attempt.id,
            submitted.providerTransactionId,
            submitted.txHash
        );
        if (submitted.status === 'SUCCESS') {
            const completed = await savingsLedgerService.handleUnstakeEvent({
                reference: attempt.reference,
                succeeded: true,
                providerTransactionId: submitted.providerTransactionId,
                txHash: submitted.txHash,
            });
            if (completed?.feeCollectionPending) {
                const feeAttempt = await savingsLedgerService.createWithdrawalFeeAttempt(
                    row.withdrawal.id
                );
                if (feeAttempt) {
                    await enqueueSavingsStage(
                        'withdrawal-fee',
                        row.withdrawal.id,
                        feeAttempt.attemptIndex
                    );
                }
            }
            if (completed?.sweepPending) {
                const sweepAttempt = await savingsLedgerService.createWithdrawalSweepAttempt(
                    row.withdrawal.id
                );
                if (sweepAttempt) {
                    await enqueueSavingsStage(
                        'withdrawal-sweep',
                        row.withdrawal.id,
                        sweepAttempt.attemptIndex
                    );
                }
            }
            return completed;
        }
        return { submitted: true, status: submitted.status };
    } catch (error) {
        const tag = typeof error === 'object' && error && '_tag' in error ? error._tag : null;
        if (tag === 'SigningSubmissionUncertainError') {
            await savingsLedgerService.markUnstakeAttemptSubmitted(attempt.id, '', null, true);
            return { submitted: true, reconciling: true };
        } else if (tag === 'StaleSequenceError') {
            await savingsLedgerService.failUnstakeAttemptForRetry(attempt.id, String(tag));
            if (attempt.attemptIndex < 4) {
                const retry = await savingsLedgerService.createUnstakeAttempt(
                    row.withdrawal.id,
                    attempt.positionBalanceBeforeUsdc,
                    { replacement: true }
                );
                if (retry) {
                    await enqueueSavingsStage('unstake', row.withdrawal.id, retry.attemptIndex);
                }
                return { submitted: false, rebuiltWithFreshSequence: true };
            }
            await savingsLedgerService.failWithdrawal(
                row.withdrawal.id,
                'The Stellar sequence remained stale after five attempts'
            );
            return {
                failed: true,
                notificationWithdrawalId: row.withdrawal.id,
                terminalNotification: {
                    userId: row.account.userId,
                    text: 'Your Blend withdrawal could not be submitted after repeated Stellar sequence conflicts. No funds moved; please contact support.',
                },
                supportAlert: `Blend withdrawal ${row.withdrawal.id} exhausted stale-sequence retries`,
            };
        } else if (tag === 'SigningFailedError') {
            await savingsLedgerService.handleUnstakeEvent({
                reference: attempt.reference,
                succeeded: false,
                providerTransactionId: '',
                txHash: null,
                failureReason: String(tag),
            });
            return {
                failed: true,
                notificationWithdrawalId: row.withdrawal.id,
                terminalNotification: {
                    userId: row.account.userId,
                    text: 'Your Blend withdrawal was rejected before funds left savings. Please try again or contact support.',
                },
                supportAlert: `Blend withdrawal ${row.withdrawal.id} was rejected by the signing provider`,
            };
        }
        throw error;
    }
};

export const processWithdrawalFee = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getWithdrawal(job.data.operationId);
    const attempt = await savingsLedgerService.getWithdrawalFeeAttempt(
        job.data.operationId,
        job.data.attemptIndex
    );
    if (
        !row?.account.stellarAddressId ||
        row.withdrawal.status !== 'fee_collection_pending' ||
        !attempt ||
        attempt.status !== 'created'
    ) {
        return { skipped: true };
    }
    const wallet = await getSavingsWallet(row.account.stellarAddressId);
    if (!wallet) throw new Error("The user's Stellar wallet record is unavailable");
    await ensureWalletDeactivated(wallet, row.account.userId);
    const usdc = azzaWalletManager.searchAssets({ network: 'Stellar', tokenName: 'USDC' })[0];
    if (!usdc) throw new Error('Stellar USDC is not configured');

    let result;
    try {
        result = await getMasterWalletClient('Stellar').withdraw(row.account.stellarAddressId, {
            address: row.withdrawal.feePayerAddress,
            amount: attempt.amountUsdc,
            assetId: getBlockradarAssetId(usdc.listItemId),
            reference: attempt.reference,
            metadata: {
                savingsWithdrawalId: row.withdrawal.id,
                savingsStage: 'withdrawal-fee',
            },
        });
    } catch (error) {
        await savingsLedgerService.markWithdrawalFeeAttemptSubmitted(attempt.id, '', null, true);
        throw error;
    }
    await savingsLedgerService.markWithdrawalFeeAttemptSubmitted(
        attempt.id,
        result.id,
        result.hash ?? null
    );
    if (result.status === 'PENDING') return { submitted: true, status: result.status };

    const handled = await savingsLedgerService.handleWithdrawalFeeEvent({
        reference: attempt.reference,
        succeeded: result.status === 'SUCCESS',
        providerTransactionId: result.id,
        txHash: result.hash ?? null,
        failureReason: result.status === 'FAILED' ? 'Provider rejected USDC fee collection' : null,
    });
    if (result.status === 'FAILED' && attempt.attemptIndex < 4) {
        const retry = await savingsLedgerService.createWithdrawalFeeAttempt(row.withdrawal.id);
        if (retry) {
            await enqueueSavingsStage('withdrawal-fee', row.withdrawal.id, retry.attemptIndex);
        }
    }
    if (handled?.completed) {
        const amount =
            row.withdrawal.mode === 'full'
                ? 'Your full Blend savings balance'
                : `${row.withdrawal.amountUsdc} USDC`;
        return {
            ...handled,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: `✅ ${amount} was withdrawn to your Stellar wallet. Network fee charged: ${attempt.amountUsdc} USDC.`,
            },
        };
    }
    return handled;
};

export const processWithdrawalSweep = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getWithdrawal(job.data.operationId);
    const attempt = await savingsLedgerService.getWithdrawalSweepAttempt(
        job.data.operationId,
        job.data.attemptIndex
    );
    if (
        !row?.account.stellarAddressId ||
        !row.account.stellarAddress ||
        !row.withdrawal.stellarTreasuryAddress ||
        row.withdrawal.status !== 'stellar_sweep_pending' ||
        !attempt ||
        attempt.status !== 'created'
    ) {
        return { skipped: true };
    }
    const wallet = await getSavingsWallet(row.account.stellarAddressId);
    if (!wallet) throw new Error("The user's Stellar wallet record is unavailable");
    await ensureWalletDeactivated(wallet, row.account.userId);
    const assembled = await buildStellarUsdcTransfer({
        sourceAddress: row.account.stellarAddress,
        destinationAddress: row.withdrawal.stellarTreasuryAddress,
        amountUsdc: attempt.amountUsdc,
    });
    try {
        const submitted = await submitSponsored({
            userAddressId: row.account.stellarAddressId,
            feePayerWalletId: row.withdrawal.feePayerWalletId,
            feePayerAddress: row.withdrawal.feePayerAddress,
            transactionXdr: assembled.transactionXdr,
            reference: attempt.reference,
            maxFeeXlm: row.withdrawal.maxNetworkFeeXlm,
            metadata: {
                savingsWithdrawalId: row.withdrawal.id,
                savingsStage: 'withdrawal-sweep',
            },
        });
        await savingsLedgerService.markWithdrawalSweepAttemptSubmitted(
            attempt.id,
            submitted.providerTransactionId,
            submitted.txHash
        );
        if (submitted.status !== 'SUCCESS') return { submitted: true, status: submitted.status };
        const handled = await savingsLedgerService.handleWithdrawalSweepEvent({
            reference: attempt.reference,
            succeeded: true,
            providerTransactionId: submitted.providerTransactionId,
            txHash: submitted.txHash,
        });
        if (handled?.payoutPending) {
            const payout = await savingsLedgerService.createWithdrawalPayoutAttempt(
                row.withdrawal.id
            );
            if (payout) {
                await enqueueSavingsStage(
                    'withdrawal-payout',
                    row.withdrawal.id,
                    payout.attemptIndex
                );
            }
        }
        return handled;
    } catch (error) {
        const tag = typeof error === 'object' && error && '_tag' in error ? error._tag : null;
        if (tag === 'SigningSubmissionUncertainError') {
            await savingsLedgerService.markWithdrawalSweepAttemptSubmitted(
                attempt.id,
                '',
                null,
                true
            );
            return { submitted: true, reconciling: true };
        }
        await savingsLedgerService.handleWithdrawalSweepEvent({
            reference: attempt.reference,
            succeeded: false,
            providerTransactionId: '',
            txHash: null,
            failureReason: error instanceof Error ? error.message : String(error),
        });
        const retry = await savingsLedgerService.createWithdrawalSweepAttempt(row.withdrawal.id);
        if (retry) {
            await enqueueSavingsStage('withdrawal-sweep', row.withdrawal.id, retry.attemptIndex);
        }
        return {
            failed: true,
            retryScheduled: Boolean(retry),
            ...(retry
                ? {}
                : {
                      supportAlert: `Blend withdrawal ${row.withdrawal.id} exhausted Stellar sweep retries; destination inventory remains reserved`,
                  }),
        };
    }
};

export const processWithdrawalPayout = async (job: Job<SavingsOperationQueueInput>) => {
    const row = await savingsLedgerService.getWithdrawal(job.data.operationId);
    const attempt = await savingsLedgerService.getWithdrawalPayoutAttempt(
        job.data.operationId,
        job.data.attemptIndex
    );
    if (
        !row?.withdrawal.destinationChain ||
        !row.withdrawal.destinationAddress ||
        !row.withdrawal.payoutTreasuryAddressId ||
        row.withdrawal.status !== 'destination_payout_pending' ||
        !attempt ||
        attempt.status !== 'created'
    ) {
        return { skipped: true };
    }
    const destinationChain = row.withdrawal.destinationChain as 'Base' | 'Solana';
    const configuredTreasury = await getPlatformAddressId('savings-hot-wallet', destinationChain);
    if (configuredTreasury !== row.withdrawal.payoutTreasuryAddressId) {
        throw new Error('Destination savings treasury configuration changed');
    }
    const asset = azzaWalletManager.searchAssets({
        network: destinationChain,
        tokenName: 'USDC',
    })[0];
    if (!asset) throw new Error(`USDC is not configured on ${destinationChain}`);
    let result;
    try {
        result = await getMasterWalletClient(destinationChain).withdraw(
            row.withdrawal.payoutTreasuryAddressId,
            {
                assetId: getBlockradarAssetId(asset.listItemId),
                amount: attempt.amountUsdc,
                address: row.withdrawal.destinationAddress,
                reference: attempt.reference,
                metadata: {
                    savingsWithdrawalId: row.withdrawal.id,
                    savingsStage: 'withdrawal-payout',
                    destinationChain,
                    serverBaseUrl: env.SERVER_BASE_URL,
                },
            }
        );
    } catch (error) {
        const isAmbiguous =
            !(error instanceof BlockradarMasterWalletApiClientError) ||
            error.statusCode === 408 ||
            error.statusCode === 409 ||
            error.statusCode === 425 ||
            error.statusCode === 429 ||
            error.statusCode >= 500;
        if (isAmbiguous) {
            await savingsLedgerService.markWithdrawalPayoutAttemptSubmitted(
                attempt.id,
                '',
                null,
                true
            );
            return { submitted: true, reconciling: true };
        }
        const handled = await savingsLedgerService.handleWithdrawalPayoutEvent({
            reference: attempt.reference,
            succeeded: false,
            providerTransactionId: '',
            txHash: null,
            failureReason: error.message,
        });
        const retry = await savingsLedgerService.createWithdrawalPayoutAttempt(row.withdrawal.id);
        if (retry) {
            await enqueueSavingsStage('withdrawal-payout', row.withdrawal.id, retry.attemptIndex);
        }
        return {
            ...handled,
            failed: true,
            retryScheduled: Boolean(retry),
            ...(retry
                ? {}
                : {
                      supportAlert: `Blend withdrawal ${row.withdrawal.id} exhausted ${destinationChain} payout retries; user funds are held in savings treasury inventory`,
                  }),
        };
    }
    await savingsLedgerService.markWithdrawalPayoutAttemptSubmitted(
        attempt.id,
        result.id,
        result.hash ?? null
    );
    if (result.status === 'PENDING') return { submitted: true, status: result.status };
    const handled = await savingsLedgerService.handleWithdrawalPayoutEvent({
        reference: attempt.reference,
        succeeded: result.status === 'SUCCESS',
        providerTransactionId: result.id,
        txHash: result.hash ?? null,
        failureReason: result.status === 'FAILED' ? 'Provider rejected destination payout' : null,
    });
    if (result.status === 'FAILED') {
        const retry = await savingsLedgerService.createWithdrawalPayoutAttempt(row.withdrawal.id);
        if (retry) {
            await enqueueSavingsStage('withdrawal-payout', row.withdrawal.id, retry.attemptIndex);
        } else {
            return {
                ...handled,
                supportAlert: `Blend withdrawal ${row.withdrawal.id} exhausted ${destinationChain} payout retries; user funds are held in savings treasury inventory`,
            };
        }
    }
    if (handled?.completed) {
        return {
            ...handled,
            notificationWithdrawalId: row.withdrawal.id,
            terminalNotification: {
                userId: row.account.userId,
                text: `✅ ${attempt.amountUsdc} USDC was paid to your Azza ${destinationChain} wallet. Network fee charged: ${row.withdrawal.chargedFeeUsdc} USDC.`,
            },
        };
    }
    return handled;
};

export const createSavingsWorkers = (connection: ConnectionOptions = connectionConfig) => [
    new Worker(QueueNames.savingsSourceDebit, processSourceDebit, { connection, concurrency: 4 }),
    new Worker(QueueNames.savingsReadiness, processReadiness, { connection, concurrency: 4 }),
    new Worker(QueueNames.savingsStellarCredit, processStellarCredit, {
        connection,
        concurrency: 4,
    }),
    new Worker(QueueNames.savingsStake, processStake, { connection, concurrency: 2 }),
    new Worker(QueueNames.savingsWithdrawalLiquidity, processWithdrawalLiquidity, {
        connection,
        concurrency: 4,
    }),
    new Worker(QueueNames.savingsUnstake, processUnstake, { connection, concurrency: 2 }),
    new Worker(QueueNames.savingsWithdrawalFee, processWithdrawalFee, {
        connection,
        concurrency: 2,
    }),
    new Worker(QueueNames.savingsWithdrawalSweep, processWithdrawalSweep, {
        connection,
        concurrency: 2,
    }),
    new Worker(QueueNames.savingsWithdrawalPayout, processWithdrawalPayout, {
        connection,
        concurrency: 2,
    }),
];
