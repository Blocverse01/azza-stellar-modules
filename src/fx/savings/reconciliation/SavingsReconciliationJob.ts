import Decimal from 'decimal.js';
import { and, eq, inArray, isNotNull, isNull, lt, sql, sum } from 'drizzle-orm';
import { db } from '@/db/drizzle';
import {
    savingsAccounts,
    savingsLedger,
    savingsMutationLeases,
    savingsSourceDebitAttempts,
    savingsStakeAttempts,
    savingsStellarCreditAttempts,
    savingsTreasuryReservations,
    savingsUnstakeAttempts,
    savingsWithdrawalFeeAttempts,
    savingsWithdrawalPayoutAttempts,
    savingsWithdrawalReservations,
    savingsWithdrawalSweepAttempts,
    savingsWithdrawals,
} from '@/db/schema/savings';
import { userBlockradarWallet, walletActivationLog } from '@/db/schema/wallet';
import { poolPositionService } from '@/fx/savings/domain/PoolPositionService';
import { savingsLedgerService } from '@/fx/savings/domain/SavingsLedgerService';
import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { getBlockradarAssetId } from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import env from '@/constants/env';
import { SAVINGS_WALLET_DEACTIVATION_REASON } from '@/constants/strings';
import azzaWalletManager from '@/runtime/wallet';

export const runSavingsReconciliation = async () => {
    const recoveredStakeNotifications: Array<{ userId: string; amountUsdc: string }> = [];
    const recoveredStakeAttempts: Array<{
        operationId: string;
        status: 'confirmed' | 'failed';
    }> = [];
    const recoveredWithdrawalNotifications: Array<{
        withdrawalId: string;
        userId: string;
        amountUsdc: string | null;
        mode: 'partial' | 'full';
        text: string;
    }> = [];
    const recoveredUnstakeAttempts: Array<{
        withdrawalId: string;
        status: 'confirmed' | 'failed';
    }> = [];
    if (env.SOROBAN_RPC_URL) {
        const { rpc } = await import('@stellar/stellar-sdk');
        const server = new rpc.Server(env.SOROBAN_RPC_URL);
        const submittedStakeAttempts = await db
            .select()
            .from(savingsStakeAttempts)
            .where(
                and(
                    inArray(savingsStakeAttempts.status, ['submitted', 'reconciling']),
                    isNotNull(savingsStakeAttempts.txHash)
                )
            );
        for (const attempt of submittedStakeAttempts) {
            if (!attempt.txHash) continue;
            let transaction;
            try {
                transaction = await server.getTransaction(attempt.txHash);
            } catch {
                // RPC ambiguity is retried by the next reconciliation tick.
                continue;
            }
            if (transaction.status !== 'SUCCESS' && transaction.status !== 'FAILED') continue;
            const event = await savingsLedgerService.handleAttemptEvent({
                stage: 'stake',
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: attempt.providerTransactionId ?? '',
                txHash: attempt.txHash,
                failureReason:
                    transaction.status === 'FAILED'
                        ? 'Soroban RPC reported the stake transaction failed'
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredStakeAttempts.push({
                operationId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (transaction.status === 'SUCCESS') {
                const operation = await savingsLedgerService.getOperation(attempt.operationId);
                if (operation) {
                    recoveredStakeNotifications.push({
                        userId: operation.account.userId,
                        amountUsdc: operation.operation.amountUsdc,
                    });
                }
            }
        }

        const submittedUnstakeAttempts = await db
            .select()
            .from(savingsUnstakeAttempts)
            .where(
                and(
                    inArray(savingsUnstakeAttempts.status, ['submitted', 'reconciling']),
                    isNotNull(savingsUnstakeAttempts.txHash)
                )
            );
        for (const attempt of submittedUnstakeAttempts) {
            if (!attempt.txHash) continue;
            let transaction;
            try {
                transaction = await server.getTransaction(attempt.txHash);
            } catch {
                continue;
            }
            if (transaction.status !== 'SUCCESS' && transaction.status !== 'FAILED') continue;
            const event = await savingsLedgerService.handleUnstakeEvent({
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: attempt.providerTransactionId ?? '',
                txHash: attempt.txHash,
                failureReason:
                    transaction.status === 'FAILED'
                        ? 'Soroban RPC reported the withdrawal transaction failed'
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredUnstakeAttempts.push({
                withdrawalId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (event.feeCollectionPending) {
                const feeAttempt = await savingsLedgerService.createWithdrawalFeeAttempt(
                    attempt.operationId
                );
                if (feeAttempt) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-fee',
                        attempt.operationId,
                        feeAttempt.attemptIndex
                    );
                }
            }
            if (event.sweepPending) {
                const sweep = await savingsLedgerService.createWithdrawalSweepAttempt(
                    attempt.operationId
                );
                if (sweep) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-sweep',
                        attempt.operationId,
                        sweep.attemptIndex
                    );
                }
            }
        }
    }

    const signingTransactionClient = getMasterWalletClient('Stellar');

    // A transport timeout can happen after the master wallet accepted the outer
    // fee-bump envelope but before the worker received its provider id or hash.
    // Resolve the immutable reference before permitting any stake retry.
    const ambiguousStakeAttempts = await db
        .select({
            attempt: savingsStakeAttempts,
            account: savingsAccounts,
            operation: savingsLedger,
        })
        .from(savingsStakeAttempts)
        .innerJoin(savingsLedger, eq(savingsStakeAttempts.operationId, savingsLedger.id))
        .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
        .where(
            and(
                inArray(savingsStakeAttempts.status, ['submitted', 'reconciling']),
                isNull(savingsStakeAttempts.txHash)
            )
        );
    for (const { attempt, account, operation } of ambiguousStakeAttempts) {
        try {
            const transactions = await signingTransactionClient.getMasterWalletTransactions({
                pageSize: 100,
            });
            const transaction = transactions.find((item) => item.reference === attempt.reference);
            if (!transaction || transaction.status === 'PENDING') continue;
            const event = await savingsLedgerService.handleAttemptEvent({
                stage: 'stake',
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: transaction.id,
                txHash: transaction.hash ?? null,
                failureReason:
                    transaction.status !== 'SUCCESS'
                        ? (transaction.reason ?? 'Blockradar reported the stake failed')
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredStakeAttempts.push({
                operationId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (transaction.status === 'SUCCESS') {
                recoveredStakeNotifications.push({
                    userId: account.userId,
                    amountUsdc: operation.amountUsdc,
                });
            }
        } catch {
            // Provider lookup ambiguity retains the mutation lease for the next tick.
        }
    }

    // An HTTP timeout can occur after Blockradar accepted a master-wallet broadcast.
    // When no hash was returned, resolve the immutable reference before permitting
    // any retry; otherwise the same withdrawal could be submitted twice.
    const ambiguousUnstakeAttempts = await db
        .select({ attempt: savingsUnstakeAttempts })
        .from(savingsUnstakeAttempts)
        .where(
            and(
                inArray(savingsUnstakeAttempts.status, ['submitted', 'reconciling']),
                isNull(savingsUnstakeAttempts.txHash)
            )
        );
    for (const { attempt } of ambiguousUnstakeAttempts) {
        try {
            const transactions = await signingTransactionClient.getMasterWalletTransactions({
                pageSize: 100,
            });
            const transaction = transactions.find((item) => item.reference === attempt.reference);
            if (!transaction || transaction.status === 'PENDING') continue;
            const event = await savingsLedgerService.handleUnstakeEvent({
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: transaction.id,
                txHash: transaction.hash ?? null,
                failureReason:
                    transaction.status !== 'SUCCESS'
                        ? (transaction.reason ?? 'Blockradar reported the withdrawal failed')
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredUnstakeAttempts.push({
                withdrawalId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (event.feeCollectionPending) {
                const feeAttempt = await savingsLedgerService.createWithdrawalFeeAttempt(
                    attempt.operationId
                );
                if (feeAttempt) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-fee',
                        attempt.operationId,
                        feeAttempt.attemptIndex
                    );
                }
            }
            if (event.sweepPending) {
                const sweep = await savingsLedgerService.createWithdrawalSweepAttempt(
                    attempt.operationId
                );
                if (sweep) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-sweep',
                        attempt.operationId,
                        sweep.attemptIndex
                    );
                }
            }
        } catch {
            // Provider lookup ambiguity retains the mutation lease and is retried later.
        }
    }

    const unresolvedWithdrawalFeeAttempts = await db
        .select({
            attempt: savingsWithdrawalFeeAttempts,
            account: savingsAccounts,
        })
        .from(savingsWithdrawalFeeAttempts)
        .innerJoin(
            savingsWithdrawals,
            eq(savingsWithdrawalFeeAttempts.operationId, savingsWithdrawals.id)
        )
        .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
        .where(inArray(savingsWithdrawalFeeAttempts.status, ['submitted', 'reconciling']));
    const recoveredWithdrawalFeeAttempts: Array<{
        withdrawalId: string;
        status: 'confirmed' | 'failed';
    }> = [];
    for (const { attempt, account } of unresolvedWithdrawalFeeAttempts) {
        if (!account.stellarAddressId) continue;
        try {
            const transactions = await signingTransactionClient.getAddressTransactions(
                account.stellarAddressId,
                { pageSize: 100 }
            );
            const transaction = transactions.find((item) => item.reference === attempt.reference);
            if (!transaction || transaction.status === 'PENDING') continue;
            const event = await savingsLedgerService.handleWithdrawalFeeEvent({
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: transaction.id,
                txHash: transaction.hash ?? null,
                failureReason:
                    transaction.status === 'FAILED'
                        ? (transaction.reason ?? 'Blockradar reported USDC fee collection failed')
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredWithdrawalFeeAttempts.push({
                withdrawalId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (!event.completed) {
                const retry = await savingsLedgerService.createWithdrawalFeeAttempt(
                    attempt.operationId
                );
                if (retry && retry.attemptIndex < 5) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-fee',
                        attempt.operationId,
                        retry.attemptIndex
                    );
                }
            }
        } catch {
            // The withdrawal stays nonterminal and its mutation lease remains held.
        }
    }

    const unresolvedSweepAttempts = await db
        .select({ attempt: savingsWithdrawalSweepAttempts })
        .from(savingsWithdrawalSweepAttempts)
        .where(inArray(savingsWithdrawalSweepAttempts.status, ['submitted', 'reconciling']));
    const recoveredWithdrawalSweepAttempts: Array<{
        withdrawalId: string;
        status: 'confirmed' | 'failed';
    }> = [];
    for (const { attempt } of unresolvedSweepAttempts) {
        try {
            const transactions = await signingTransactionClient.getMasterWalletTransactions({
                pageSize: 100,
            });
            const transaction = transactions.find((item) => item.reference === attempt.reference);
            if (!transaction || transaction.status === 'PENDING') continue;
            const event = await savingsLedgerService.handleWithdrawalSweepEvent({
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: transaction.id,
                txHash: transaction.hash ?? null,
                failureReason:
                    transaction.status !== 'SUCCESS'
                        ? (transaction.reason ?? 'Blockradar reported Stellar sweep failed')
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredWithdrawalSweepAttempts.push({
                withdrawalId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (event.payoutPending) {
                const payout = await savingsLedgerService.createWithdrawalPayoutAttempt(
                    attempt.operationId
                );
                if (payout) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-payout',
                        attempt.operationId,
                        payout.attemptIndex
                    );
                }
            } else if (transaction.status === 'FAILED') {
                const retry = await savingsLedgerService.createWithdrawalSweepAttempt(
                    attempt.operationId
                );
                if (retry) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-sweep',
                        attempt.operationId,
                        retry.attemptIndex
                    );
                }
            }
        } catch {
            // Ambiguous sweeps retain destination inventory and the mutation lease.
        }
    }

    const unresolvedPayoutAttempts = await db
        .select({ attempt: savingsWithdrawalPayoutAttempts, withdrawal: savingsWithdrawals })
        .from(savingsWithdrawalPayoutAttempts)
        .innerJoin(
            savingsWithdrawals,
            eq(savingsWithdrawalPayoutAttempts.operationId, savingsWithdrawals.id)
        )
        .where(inArray(savingsWithdrawalPayoutAttempts.status, ['submitted', 'reconciling']));
    const recoveredWithdrawalPayoutAttempts: Array<{
        withdrawalId: string;
        status: 'confirmed' | 'failed';
    }> = [];
    for (const { attempt, withdrawal } of unresolvedPayoutAttempts) {
        if (!withdrawal.destinationChain || !withdrawal.payoutTreasuryAddressId) continue;
        try {
            const transactions = await getMasterWalletClient(
                withdrawal.destinationChain as 'Base' | 'Solana'
            ).getAddressTransactions(withdrawal.payoutTreasuryAddressId, { pageSize: 100 });
            const transaction = transactions.find((item) => item.reference === attempt.reference);
            if (!transaction || transaction.status === 'PENDING') continue;
            const event = await savingsLedgerService.handleWithdrawalPayoutEvent({
                reference: attempt.reference,
                succeeded: transaction.status === 'SUCCESS',
                providerTransactionId: transaction.id,
                txHash: transaction.hash ?? null,
                failureReason:
                    transaction.status === 'FAILED'
                        ? (transaction.reason ?? 'Blockradar reported destination payout failed')
                        : null,
            });
            if (!event || event.duplicate) continue;
            recoveredWithdrawalPayoutAttempts.push({
                withdrawalId: attempt.operationId,
                status: transaction.status === 'SUCCESS' ? 'confirmed' : 'failed',
            });
            if (transaction.status === 'FAILED') {
                const retry = await savingsLedgerService.createWithdrawalPayoutAttempt(
                    attempt.operationId
                );
                if (retry) {
                    const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
                    await enqueueSavingsStage(
                        'withdrawal-payout',
                        attempt.operationId,
                        retry.attemptIndex
                    );
                }
            }
        } catch {
            // Ambiguous payouts retain destination inventory and the mutation lease.
        }
    }

    const staleBefore = new Date(Date.now() - 15 * 60_000).toISOString();
    const staleAttempts = (
        await Promise.all(
            [
                savingsSourceDebitAttempts,
                savingsStellarCreditAttempts,
                savingsStakeAttempts,
                savingsUnstakeAttempts,
                savingsWithdrawalFeeAttempts,
                savingsWithdrawalSweepAttempts,
                savingsWithdrawalPayoutAttempts,
            ].map((table) =>
                db
                    .select({
                        id: table.id,
                        operationId: table.operationId,
                        status: table.status,
                    })
                    .from(table)
                    .where(
                        and(
                            inArray(table.status, ['submitted', 'reconciling']),
                            lt(table.updatedAt, staleBefore)
                        )
                    )
            )
        )
    ).flat();

    const staleCreatedUnstakeAttempts = await db
        .select({ attempt: savingsUnstakeAttempts })
        .from(savingsUnstakeAttempts)
        .innerJoin(
            savingsWithdrawals,
            eq(savingsUnstakeAttempts.operationId, savingsWithdrawals.id)
        )
        .where(
            and(
                eq(savingsUnstakeAttempts.status, 'created'),
                eq(savingsWithdrawals.status, 'unstake_pending'),
                lt(
                    savingsUnstakeAttempts.updatedAt,
                    new Date(Date.now() - 2 * 60_000).toISOString()
                )
            )
        );
    const requeuedUnstakeAttempts: string[] = [];
    if (staleCreatedUnstakeAttempts.length > 0) {
        const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
        for (const { attempt } of staleCreatedUnstakeAttempts) {
            await enqueueSavingsStage('unstake', attempt.operationId, attempt.attemptIndex);
            requeuedUnstakeAttempts.push(attempt.id);
        }
    }

    const staleCreatedWithdrawalFeeAttempts = await db
        .select({ attempt: savingsWithdrawalFeeAttempts })
        .from(savingsWithdrawalFeeAttempts)
        .innerJoin(
            savingsWithdrawals,
            eq(savingsWithdrawalFeeAttempts.operationId, savingsWithdrawals.id)
        )
        .where(
            and(
                eq(savingsWithdrawalFeeAttempts.status, 'created'),
                eq(savingsWithdrawals.status, 'fee_collection_pending'),
                lt(
                    savingsWithdrawalFeeAttempts.updatedAt,
                    new Date(Date.now() - 2 * 60_000).toISOString()
                )
            )
        );
    const requeuedWithdrawalFeeAttempts: string[] = [];
    if (staleCreatedWithdrawalFeeAttempts.length > 0) {
        const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
        for (const { attempt } of staleCreatedWithdrawalFeeAttempts) {
            await enqueueSavingsStage('withdrawal-fee', attempt.operationId, attempt.attemptIndex);
            requeuedWithdrawalFeeAttempts.push(attempt.id);
        }
    }

    const staleCreatedSweepAttempts = await db
        .select({ attempt: savingsWithdrawalSweepAttempts })
        .from(savingsWithdrawalSweepAttempts)
        .innerJoin(
            savingsWithdrawals,
            eq(savingsWithdrawalSweepAttempts.operationId, savingsWithdrawals.id)
        )
        .where(
            and(
                eq(savingsWithdrawalSweepAttempts.status, 'created'),
                eq(savingsWithdrawals.status, 'stellar_sweep_pending'),
                lt(
                    savingsWithdrawalSweepAttempts.updatedAt,
                    new Date(Date.now() - 2 * 60_000).toISOString()
                )
            )
        );
    const requeuedWithdrawalSweepAttempts: string[] = [];
    if (staleCreatedSweepAttempts.length > 0) {
        const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
        for (const { attempt } of staleCreatedSweepAttempts) {
            await enqueueSavingsStage(
                'withdrawal-sweep',
                attempt.operationId,
                attempt.attemptIndex
            );
            requeuedWithdrawalSweepAttempts.push(attempt.id);
        }
    }

    const staleCreatedPayoutAttempts = await db
        .select({ attempt: savingsWithdrawalPayoutAttempts })
        .from(savingsWithdrawalPayoutAttempts)
        .innerJoin(
            savingsWithdrawals,
            eq(savingsWithdrawalPayoutAttempts.operationId, savingsWithdrawals.id)
        )
        .where(
            and(
                eq(savingsWithdrawalPayoutAttempts.status, 'created'),
                eq(savingsWithdrawals.status, 'destination_payout_pending'),
                lt(
                    savingsWithdrawalPayoutAttempts.updatedAt,
                    new Date(Date.now() - 2 * 60_000).toISOString()
                )
            )
        );
    const requeuedWithdrawalPayoutAttempts: string[] = [];
    if (staleCreatedPayoutAttempts.length > 0) {
        const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
        for (const { attempt } of staleCreatedPayoutAttempts) {
            await enqueueSavingsStage(
                'withdrawal-payout',
                attempt.operationId,
                attempt.attemptIndex
            );
            requeuedWithdrawalPayoutAttempts.push(attempt.id);
        }
    }

    const sourceWithoutCredit = await db
        .select({ operationId: savingsLedger.id })
        .from(savingsLedger)
        .where(
            and(
                eq(savingsLedger.fundingRoute, 'inventory'),
                inArray(savingsLedger.status, ['source_debited', 'stellar_credit_pending'])
            )
        );
    const creditWithoutStake = await db
        .select({ operationId: savingsLedger.id })
        .from(savingsLedger)
        .where(
            inArray(savingsLedger.status, [
                'address_preparation_pending',
                'stellar_credited',
                'stake_pending',
            ])
        );
    const expiredReservations = await db
        .select()
        .from(savingsTreasuryReservations)
        .where(
            and(
                eq(savingsTreasuryReservations.status, 'reserved'),
                lt(savingsTreasuryReservations.expiresAt, new Date().toISOString())
            )
        );
    const expiredWithdrawalReservations = await db
        .select()
        .from(savingsWithdrawalReservations)
        .where(
            and(
                eq(savingsWithdrawalReservations.status, 'reserved'),
                lt(savingsWithdrawalReservations.expiresAt, new Date().toISOString())
            )
        );

    const expiredLiquidityRows = await db
        .select({ withdrawal: savingsWithdrawals, account: savingsAccounts })
        .from(savingsWithdrawals)
        .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
        .where(
            and(
                eq(savingsWithdrawals.status, 'liquidity_pending'),
                lt(savingsWithdrawals.liquidityDeadlineAt, new Date().toISOString())
            )
        );
    const expiredLiquidityWithdrawals: string[] = [];
    for (const row of expiredLiquidityRows) {
        const cancelled = await savingsLedgerService.expireLiquidityWithdrawal(row.withdrawal.id);
        if (cancelled) {
            expiredLiquidityWithdrawals.push(row.withdrawal.id);
        }
    }

    const staleLiquidityBefore = new Date(Date.now() - 6 * 60_000).toISOString();
    const staleLiquidityRows = await db
        .select({ id: savingsWithdrawals.id })
        .from(savingsWithdrawals)
        .where(
            and(
                eq(savingsWithdrawals.status, 'liquidity_pending'),
                lt(savingsWithdrawals.updatedAt, staleLiquidityBefore),
                sql`${savingsWithdrawals.liquidityDeadlineAt} > NOW()`
            )
        );
    const requeuedLiquidityWithdrawals: string[] = [];
    if (staleLiquidityRows.length > 0) {
        const { enqueueSavingsStage } = await import('@/fx/savings/queue/integration');
        const reconciliationSlot = Math.floor(Date.now() / (5 * 60_000));
        for (const row of staleLiquidityRows) {
            await enqueueSavingsStage('withdrawal-liquidity', row.id, reconciliationSlot);
            requeuedLiquidityWithdrawals.push(row.id);
        }
    }

    const walletLifecycleRows = await db
        .select({
            status: savingsLedger.status,
            addressId: savingsAccounts.stellarAddressId,
            userId: savingsAccounts.userId,
        })
        .from(savingsLedger)
        .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
        .where(
            inArray(savingsLedger.status, [
                'address_preparation_pending',
                'source_debited',
                'stellar_credit_pending',
                'stellar_credited',
                'stake_pending',
            ])
        );
    const withdrawalWalletLifecycleRows = await db
        .select({
            status: savingsWithdrawals.status,
            addressId: savingsAccounts.stellarAddressId,
            userId: savingsAccounts.userId,
        })
        .from(savingsWithdrawals)
        .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
        .where(
            inArray(savingsWithdrawals.status, [
                'unstake_pending',
                'stellar_sweep_pending',
                'destination_payout_pending',
            ])
        );
    const recoveredWalletDeactivations: string[] = [];
    const uniqueWallets = new Map(
        [...walletLifecycleRows, ...withdrawalWalletLifecycleRows]
            .filter((row) => row.addressId !== null)
            .map((row) => [row.addressId!, row] as const)
    );
    const stellarClient = getMasterWalletClient('Stellar');
    for (const [addressId, lifecycle] of uniqueWallets) {
        const [wallet] = await db
            .select()
            .from(userBlockradarWallet)
            .where(eq(userBlockradarWallet.addressId, addressId))
            .limit(1);
        if (!wallet) continue;

        let remote;
        try {
            remote = await stellarClient.getAddress(addressId, { bypassCache: true });
        } catch {
            continue;
        }
        const mustBeDeactivated = [
            'stellar_credit_pending',
            'stellar_credited',
            'stake_pending',
            'unstake_pending',
            'stellar_sweep_pending',
            'destination_payout_pending',
        ].includes(lifecycle.status);
        if (remote.isActive && mustBeDeactivated) {
            try {
                await stellarClient.updateAddress(addressId, { isActive: false });
                remote = { ...remote, isActive: false };
            } catch {
                continue;
            }
        }
        if (
            remote.isActive ||
            (!wallet.isActive && wallet.deactivationReason === SAVINGS_WALLET_DEACTIVATION_REASON)
        ) {
            continue;
        }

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
                userId: lifecycle.userId,
                action: 'deactivate',
                reason: SAVINGS_WALLET_DEACTIVATION_REASON,
                blockchainNetwork: wallet.blockchainNetwork,
            });
        });
        recoveredWalletDeactivations.push(wallet.id);
    }

    const [collected] = await db
        .select({ total: sum(savingsLedger.amountUsdc) })
        .from(savingsLedger)
        .where(
            and(
                eq(savingsLedger.fundingRoute, 'inventory'),
                inArray(savingsLedger.status, [
                    'source_debited',
                    'stellar_credit_pending',
                    'stellar_credited',
                    'stake_pending',
                    'active',
                ])
            )
        );
    const [consumed] = await db
        .select({ total: sum(savingsTreasuryReservations.amountUsdc) })
        .from(savingsTreasuryReservations)
        .where(eq(savingsTreasuryReservations.status, 'consumed'));

    const activeAccounts = await db
        .select()
        .from(savingsAccounts)
        .where(eq(savingsAccounts.status, 'active'));
    const missingPositions: string[] = [];
    const strandedUserStellarUsdc: Array<{ accountId: string; balanceUsdc: string }> = [];
    const stellarUsdc = azzaWalletManager.searchAssets({
        network: 'Stellar',
        tokenName: 'USDC',
    })[0];
    if (stellarUsdc) {
        const creditedAccounts = await db
            .select({ account: savingsAccounts })
            .from(savingsAccounts)
            .innerJoin(savingsLedger, eq(savingsLedger.accountId, savingsAccounts.id))
            .where(
                inArray(savingsLedger.status, [
                    'address_preparation_pending',
                    'stellar_credited',
                    'stake_pending',
                ])
            );
        const client = getMasterWalletClient('Stellar');
        for (const { account } of creditedAccounts) {
            if (!account.stellarAddressId) continue;
            try {
                const balance = await client.getBalance(
                    account.stellarAddressId,
                    getBlockradarAssetId(stellarUsdc.listItemId)
                );
                if (new Decimal(balance.balance).gt(0)) {
                    strandedUserStellarUsdc.push({
                        accountId: account.id,
                        balanceUsdc: new Decimal(balance.balance).toFixed(7),
                    });
                }
            } catch {
                // Ambiguous provider reads are retried by the next reconciliation tick.
            }
        }
    }
    for (const account of activeAccounts) {
        if (!account.stellarAddress) {
            missingPositions.push(account.id);
            continue;
        }
        try {
            const position = await poolPositionService.getPosition(account.stellarAddress);
            if (new Decimal(position.currentBalanceUsdc).isZero())
                missingPositions.push(account.id);
        } catch {
            // RPC outages are represented by stale-attempt/monitoring alerts elsewhere;
            // never classify a position as missing on an ambiguous read.
        }
    }

    const pendingWithdrawalNotifications = await db
        .select({ withdrawal: savingsWithdrawals, account: savingsAccounts })
        .from(savingsWithdrawals)
        .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
        .where(
            and(
                inArray(savingsWithdrawals.status, ['completed', 'cancelled', 'failed']),
                isNull(savingsWithdrawals.notificationSentAt)
            )
        );
    for (const row of pendingWithdrawalNotifications) {
        recoveredWithdrawalNotifications.push({
            withdrawalId: row.withdrawal.id,
            userId: row.account.userId,
            amountUsdc: row.withdrawal.amountUsdc,
            mode: row.withdrawal.mode,
            text:
                row.withdrawal.status === 'completed'
                    ? row.withdrawal.mode === 'full'
                        ? `✅ Your full Blend savings balance was withdrawn to your ${row.withdrawal.destinationChain ?? 'Stellar'} wallet. Network fee charged: ${row.withdrawal.chargedFeeUsdc} USDC.`
                        : `✅ ${row.withdrawal.payoutAmountUsdc ?? row.withdrawal.amountUsdc} USDC was withdrawn to your ${row.withdrawal.destinationChain ?? 'Stellar'} wallet. Network fee charged: ${row.withdrawal.chargedFeeUsdc} USDC.`
                    : row.withdrawal.status === 'cancelled'
                      ? 'Blend liquidity did not recover within one hour. Your withdrawal was cancelled and your funds remain in savings.'
                      : 'Your Blend withdrawal failed before funds left savings. Please try again or contact support.',
        });
    }

    const activeMutationLeases = await db
        .select()
        .from(savingsMutationLeases)
        .where(eq(savingsMutationLeases.status, 'active'));
    const releasedLeakedMutationLeases: string[] = [];
    for (const lease of activeMutationLeases) {
        let terminal = false;
        if (lease.operationType === 'deposit') {
            const [operation] = await db
                .select({ status: savingsLedger.status })
                .from(savingsLedger)
                .where(eq(savingsLedger.id, lease.operationId))
                .limit(1);
            terminal = Boolean(
                operation && ['active', 'cancelled', 'failed'].includes(operation.status)
            );
        } else {
            const [withdrawal] = await db
                .select({ status: savingsWithdrawals.status })
                .from(savingsWithdrawals)
                .where(eq(savingsWithdrawals.id, lease.operationId))
                .limit(1);
            terminal = Boolean(
                withdrawal && ['completed', 'cancelled', 'failed'].includes(withdrawal.status)
            );
        }
        if (terminal) {
            const released = await savingsLedgerService.releaseTerminalMutationLease(
                lease.operationType as 'deposit' | 'withdrawal',
                lease.operationId
            );
            if (released) releasedLeakedMutationLeases.push(lease.id);
        }
    }

    const completedFullWithdrawals = await db
        .select({ withdrawalId: savingsWithdrawals.id, account: savingsAccounts })
        .from(savingsWithdrawals)
        .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
        .where(
            and(eq(savingsWithdrawals.status, 'completed'), eq(savingsWithdrawals.mode, 'full'))
        );
    const fullWithdrawalsWithPosition: Array<{
        withdrawalId: string;
        balanceUsdc: string;
    }> = [];
    for (const row of completedFullWithdrawals) {
        if (!row.account.stellarAddress) continue;
        try {
            const position = await poolPositionService.getPosition(row.account.stellarAddress);
            if (new Decimal(position.currentBalanceUsdc).gt('0.0000001')) {
                fullWithdrawalsWithPosition.push({
                    withdrawalId: row.withdrawalId,
                    balanceUsdc: position.currentBalanceUsdc,
                });
            }
        } catch {
            continue;
        }
    }

    return {
        recoveredStakeAttempts,
        recoveredStakeNotifications,
        recoveredUnstakeAttempts,
        recoveredWithdrawalFeeAttempts,
        recoveredWithdrawalSweepAttempts,
        recoveredWithdrawalPayoutAttempts,
        recoveredWithdrawalNotifications,
        recoveredWalletDeactivations,
        staleAttempts,
        requeuedUnstakeAttempts,
        requeuedWithdrawalFeeAttempts,
        requeuedWithdrawalSweepAttempts,
        requeuedWithdrawalPayoutAttempts,
        sourceWithoutCredit,
        creditWithoutStake,
        expiredReservations,
        expiredWithdrawalReservations,
        expiredLiquidityWithdrawals,
        requeuedLiquidityWithdrawals,
        releasedLeakedMutationLeases,
        treasuryAccounting: {
            sourceCollectedUsdc: new Decimal(collected?.total ?? '0').toFixed(7),
            stellarInventoryConsumedUsdc: new Decimal(consumed?.total ?? '0').toFixed(7),
        },
        missingPositions,
        strandedUserStellarUsdc,
        fullWithdrawalsWithPosition,
    };
};
