import Decimal from 'decimal.js';
import { and, eq, inArray, lt, sql, sum } from 'drizzle-orm';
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
import {
    SAVINGS_UNSTAKE_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX,
} from '@/constants/strings';
import {
    calculateWithdrawalPayoutAmount,
    calculateWithdrawalPrincipalReduction,
} from '@/fx/savings/domain/withdrawal-calculations';
import { SavingsInvariantError } from '@/fx/savings/shared/errors';

export const IN_FLIGHT_STATUSES = [
    'awaiting_confirmation',
    'address_preparation_pending',
    'source_debit_pending',
    'source_debited',
    'stellar_credit_pending',
    'stellar_credited',
    'stake_pending',
] as const;

type AttemptTable =
    | typeof savingsSourceDebitAttempts
    | typeof savingsStellarCreditAttempts
    | typeof savingsStakeAttempts;

export class SavingsLedgerService {
    private attemptTable(stage: 'source-debit' | 'stellar-credit' | 'stake'): AttemptTable {
        return stage === 'source-debit'
            ? savingsSourceDebitAttempts
            : stage === 'stellar-credit'
              ? savingsStellarCreditAttempts
              : savingsStakeAttempts;
    }

    async getOperationForUser(operationId: string, userId: string) {
        const [row] = await db
            .select({ operation: savingsLedger, account: savingsAccounts })
            .from(savingsLedger)
            .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
            .where(and(eq(savingsLedger.id, operationId), eq(savingsAccounts.userId, userId)))
            .limit(1);
        return row ?? null;
    }

    async getOperation(operationId: string) {
        const [row] = await db
            .select({ operation: savingsLedger, account: savingsAccounts })
            .from(savingsLedger)
            .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
            .where(eq(savingsLedger.id, operationId))
            .limit(1);
        return row ?? null;
    }

    async setAccountAddress(accountId: string, addressId: string, address: string) {
        const [account] = await db
            .update(savingsAccounts)
            .set({
                stellarAddressId: addressId,
                stellarAddress: address,
                status: 'ready',
                updatedAt: new Date().toISOString(),
            })
            .where(eq(savingsAccounts.id, accountId))
            .returning();
        return account;
    }

    async getAccountForUser(userId: string, poolId: string) {
        const [account] = await db
            .select()
            .from(savingsAccounts)
            .where(and(eq(savingsAccounts.userId, userId), eq(savingsAccounts.poolId, poolId)))
            .limit(1);
        return account ?? null;
    }

    async prepare(input: {
        userId: string;
        poolId: string;
        amountUsdc: string;
        fundingRoute: 'stellar_direct' | 'inventory';
        sourceChain: string;
        sourceAssetId: string;
        sourceTreasuryAddressId: string | null;
        sourceTreasuryAddress: string | null;
        networkFeeAmount: string;
        networkFeeAssetId: string;
        estimatedBlendFeeXlm: string;
        estimatedFeeUsdc: string;
        maxFeeUsdc: string;
        feePayerWalletId: string;
        feePayerAddress: string;
        expiresAt: string;
    }) {
        return db.transaction(async (tx) => {
            let [account] = await tx
                .select()
                .from(savingsAccounts)
                .where(
                    and(
                        eq(savingsAccounts.userId, input.userId),
                        eq(savingsAccounts.poolId, input.poolId)
                    )
                )
                .limit(1);
            if (!account) {
                [account] = await tx
                    .insert(savingsAccounts)
                    .values({ userId: input.userId, poolId: input.poolId })
                    .onConflictDoNothing()
                    .returning();
                if (!account) {
                    [account] = await tx
                        .select()
                        .from(savingsAccounts)
                        .where(
                            and(
                                eq(savingsAccounts.userId, input.userId),
                                eq(savingsAccounts.poolId, input.poolId)
                            )
                        )
                        .limit(1);
                }
            }
            if (!account) throw new Error('Failed to create savings account');

            // Serialize quote creation per account. Expired, unconfirmed quotes are
            // terminally cancelled here so they cannot hold the partial unique index
            // forever when a user never presses either WhatsApp button.
            await tx
                .select({ id: savingsAccounts.id })
                .from(savingsAccounts)
                .where(eq(savingsAccounts.id, account.id))
                .for('update');
            const now = new Date().toISOString();
            await tx
                .update(savingsLedger)
                .set({ status: 'cancelled', updatedAt: now })
                .where(
                    and(
                        eq(savingsLedger.accountId, account.id),
                        eq(savingsLedger.status, 'awaiting_confirmation'),
                        lt(savingsLedger.confirmationExpiresAt, now)
                    )
                );
            const [activeLease] = await tx
                .select({
                    operationId: savingsMutationLeases.operationId,
                })
                .from(savingsMutationLeases)
                .where(
                    and(
                        eq(savingsMutationLeases.accountId, account.id),
                        eq(savingsMutationLeases.status, 'active')
                    )
                )
                .limit(1);
            if (activeLease) {
                throw new SavingsInvariantError({
                    message: 'A savings mutation is already in progress',
                    operationId: activeLease.operationId,
                });
            }
            const [inFlight] = await tx
                .select()
                .from(savingsLedger)
                .where(
                    and(
                        eq(savingsLedger.accountId, account.id),
                        inArray(savingsLedger.status, [...IN_FLIGHT_STATUSES])
                    )
                )
                .limit(1);
            if (inFlight) {
                if (inFlight.status === 'awaiting_confirmation') {
                    return { account, operation: inFlight, existing: true } as const;
                }
                throw new SavingsInvariantError({
                    message: 'A savings deposit is already processing',
                    operationId: inFlight.id,
                });
            }

            const [operation] = await tx
                .insert(savingsLedger)
                .values({
                    accountId: account.id,
                    amountUsdc: input.amountUsdc,
                    fundingRoute: input.fundingRoute,
                    sourceChain: input.sourceChain,
                    sourceAssetId: input.sourceAssetId,
                    sourceTreasuryAddressId: input.sourceTreasuryAddressId,
                    sourceTreasuryAddress: input.sourceTreasuryAddress,
                    networkFeeAmount: input.networkFeeAmount,
                    networkFeeAssetId: input.networkFeeAssetId,
                    estimatedBlendFeeXlm: input.estimatedBlendFeeXlm,
                    estimatedFeeUsdc: input.estimatedFeeUsdc,
                    maxFeeUsdc: input.maxFeeUsdc,
                    feePayerWalletId: input.feePayerWalletId,
                    feePayerAddress: input.feePayerAddress,
                    confirmationExpiresAt: input.expiresAt,
                })
                .returning();
            return { account, operation, existing: false } as const;
        });
    }

    async confirmInventory(input: {
        operationId: string;
        userId: string;
        getAvailableStellarUsdc: () => Promise<string>;
        treasuryAddressId: string;
        chargedFeeUsdc: string;
        reservationTtlMinutes?: number;
    }) {
        return db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('savings-stellar-usdc'))`);
            const [operation] = await tx
                .select({ operation: savingsLedger, account: savingsAccounts })
                .from(savingsLedger)
                .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
                .where(eq(savingsLedger.id, input.operationId))
                .for('update')
                .limit(1);
            if (!operation || operation.account.userId !== input.userId) {
                throw new SavingsInvariantError({
                    message: 'Savings operation not found',
                    operationId: input.operationId,
                });
            }
            if (operation.operation.fundingRoute !== 'inventory') {
                throw new SavingsInvariantError({
                    message: 'Savings operation does not use treasury inventory',
                    operationId: input.operationId,
                });
            }
            if (operation.operation.status !== 'awaiting_confirmation') {
                return {
                    operation: operation.operation,
                    newlyConfirmed: false,
                    expired: false,
                } as const;
            }
            if (new Date(operation.operation.confirmationExpiresAt).getTime() <= Date.now()) {
                const [expired] = await tx
                    .update(savingsLedger)
                    .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
                    .where(eq(savingsLedger.id, input.operationId))
                    .returning();
                return { operation: expired, newlyConfirmed: false, expired: true } as const;
            }

            const [activeLease] = await tx
                .select({ operationId: savingsMutationLeases.operationId })
                .from(savingsMutationLeases)
                .where(
                    and(
                        eq(savingsMutationLeases.accountId, operation.operation.accountId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                )
                .limit(1);
            if (activeLease) {
                throw new SavingsInvariantError({
                    message: 'A savings mutation is already in progress',
                    operationId: activeLease.operationId,
                });
            }

            const availableStellarUsdc = await input.getAvailableStellarUsdc();
            const [reserved] = await tx
                .select({ total: sum(savingsTreasuryReservations.amountUsdc) })
                .from(savingsTreasuryReservations)
                .where(eq(savingsTreasuryReservations.status, 'reserved'));
            const unreserved = new Decimal(availableStellarUsdc).minus(reserved?.total ?? '0');
            if (unreserved.lt(operation.operation.amountUsdc)) {
                throw new SavingsInvariantError({
                    message: 'Insufficient unreserved Stellar USDC treasury inventory',
                    operationId: input.operationId,
                });
            }

            const now = new Date();
            await tx.insert(savingsMutationLeases).values({
                accountId: operation.operation.accountId,
                operationType: 'deposit',
                operationId: input.operationId,
            });
            await tx.insert(savingsTreasuryReservations).values({
                operationId: input.operationId,
                treasuryAddressId: input.treasuryAddressId,
                amountUsdc: operation.operation.amountUsdc,
                expiresAt: new Date(
                    now.getTime() + (input.reservationTtlMinutes ?? 60) * 60_000
                ).toISOString(),
            });
            const [updated] = await tx
                .update(savingsLedger)
                .set({
                    status: 'source_debit_pending',
                    chargedFeeUsdc: input.chargedFeeUsdc,
                    version: sql`${savingsLedger.version} + 1`,
                    updatedAt: now.toISOString(),
                })
                .where(eq(savingsLedger.id, input.operationId))
                .returning();
            return { operation: updated, newlyConfirmed: true, expired: false } as const;
        });
    }

    async confirmStellarDirect(input: {
        operationId: string;
        userId: string;
        chargedFeeUsdc: string;
    }) {
        return db.transaction(async (tx) => {
            const [operation] = await tx
                .select({ operation: savingsLedger, account: savingsAccounts })
                .from(savingsLedger)
                .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
                .where(eq(savingsLedger.id, input.operationId))
                .for('update')
                .limit(1);
            if (!operation || operation.account.userId !== input.userId) {
                throw new SavingsInvariantError({
                    message: 'Savings operation not found',
                    operationId: input.operationId,
                });
            }
            if (operation.operation.fundingRoute !== 'stellar_direct') {
                throw new SavingsInvariantError({
                    message: 'Savings operation is not a direct Stellar deposit',
                    operationId: input.operationId,
                });
            }
            if (operation.operation.status !== 'awaiting_confirmation') {
                return {
                    operation: operation.operation,
                    newlyConfirmed: false,
                    expired: false,
                } as const;
            }
            if (new Date(operation.operation.confirmationExpiresAt).getTime() <= Date.now()) {
                const [expired] = await tx
                    .update(savingsLedger)
                    .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
                    .where(eq(savingsLedger.id, input.operationId))
                    .returning();
                return { operation: expired, newlyConfirmed: false, expired: true } as const;
            }

            const [activeLease] = await tx
                .select({ operationId: savingsMutationLeases.operationId })
                .from(savingsMutationLeases)
                .where(
                    and(
                        eq(savingsMutationLeases.accountId, operation.operation.accountId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                )
                .limit(1);
            if (activeLease) {
                throw new SavingsInvariantError({
                    message: 'A savings mutation is already in progress',
                    operationId: activeLease.operationId,
                });
            }

            await tx.insert(savingsMutationLeases).values({
                accountId: operation.operation.accountId,
                operationType: 'deposit',
                operationId: input.operationId,
            });
            const [updated] = await tx
                .update(savingsLedger)
                .set({
                    status: 'source_debit_pending',
                    chargedFeeUsdc: input.chargedFeeUsdc,
                    version: sql`${savingsLedger.version} + 1`,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsLedger.id, input.operationId))
                .returning();
            return { operation: updated, newlyConfirmed: true, expired: false } as const;
        });
    }

    async cancel(operationId: string, userId: string) {
        return db.transaction(async (tx) => {
            const [row] = await tx
                .select({ operation: savingsLedger, account: savingsAccounts })
                .from(savingsLedger)
                .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
                .where(eq(savingsLedger.id, operationId))
                .for('update')
                .limit(1);
            if (!row || row.account.userId !== userId) return null;
            if (row.operation.status !== 'awaiting_confirmation') return row.operation;
            const [cancelled] = await tx
                .update(savingsLedger)
                .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
                .where(eq(savingsLedger.id, operationId))
                .returning();
            return cancelled;
        });
    }

    async createAttempt(table: AttemptTable, operationId: string, prefix: string) {
        return db.transaction(async (tx) => {
            const rows = await tx
                .select({ attemptIndex: table.attemptIndex })
                .from(table)
                .where(eq(table.operationId, operationId))
                .orderBy(sql`${table.attemptIndex} DESC`)
                .limit(1);
            const attemptIndex = (rows[0]?.attemptIndex ?? -1) + 1;
            const [attempt] = await tx
                .insert(table)
                .values({
                    operationId,
                    attemptIndex,
                    reference: `${prefix}${operationId}-${attemptIndex}`,
                })
                .returning();
            return attempt;
        });
    }

    async getAttempt(
        stage: 'source-debit' | 'stellar-credit' | 'stake',
        operationId: string,
        attemptIndex: number
    ) {
        const table = this.attemptTable(stage);
        const [attempt] = await db
            .select()
            .from(table)
            .where(and(eq(table.operationId, operationId), eq(table.attemptIndex, attemptIndex)))
            .limit(1);
        return attempt ?? null;
    }

    async markAttemptSubmitted(
        stage: 'source-debit' | 'stellar-credit' | 'stake',
        attemptId: string,
        providerTransactionId: string,
        txHash: string | null,
        reconciling = false
    ) {
        const table = this.attemptTable(stage);
        await db
            .update(table)
            .set({
                status: reconciling ? 'reconciling' : 'submitted',
                providerTransactionId,
                txHash,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(table.id, attemptId));
    }

    async transition(
        operationId: string,
        expected:
            | 'address_preparation_pending'
            | 'source_debited'
            | 'stellar_credit_pending'
            | 'stellar_credited'
            | 'stake_pending',
        next: 'stellar_credit_pending' | 'stake_pending'
    ) {
        const [row] = await db
            .update(savingsLedger)
            .set({ status: next, updatedAt: new Date().toISOString() })
            .where(and(eq(savingsLedger.id, operationId), eq(savingsLedger.status, expected)))
            .returning();
        return row ?? null;
    }

    async principalForAccount(accountId: string): Promise<string> {
        const [deposits, withdrawals] = await Promise.all([
            db
                .select({ principal: sum(savingsLedger.amountUsdc) })
                .from(savingsLedger)
                .where(
                    and(
                        eq(savingsLedger.accountId, accountId),
                        inArray(savingsLedger.status, ['active'])
                    )
                ),
            db
                .select({ reduction: sum(savingsWithdrawals.principalReductionUsdc) })
                .from(savingsWithdrawals)
                .where(
                    and(
                        eq(savingsWithdrawals.accountId, accountId),
                        eq(savingsWithdrawals.status, 'completed')
                    )
                ),
        ]);
        return Decimal.max(
            new Decimal(deposits[0]?.principal ?? '0').minus(withdrawals[0]?.reduction ?? '0'),
            0
        ).toFixed(7);
    }

    async handleAttemptEvent(input: {
        stage: 'source-debit' | 'stellar-credit' | 'stake';
        reference: string;
        succeeded: boolean;
        providerTransactionId: string;
        txHash: string | null;
        failureReason?: string | null;
        /** Retryable failures close only the attempt. Terminal failures also
         * make the deposit operation visible to reconciliation and support. */
        terminalFailure?: boolean;
    }) {
        const table =
            input.stage === 'source-debit'
                ? savingsSourceDebitAttempts
                : input.stage === 'stellar-credit'
                  ? savingsStellarCreditAttempts
                  : savingsStakeAttempts;
        return db.transaction(async (tx) => {
            const [attempt] = await tx
                .select()
                .from(table)
                .where(eq(table.reference, input.reference))
                .for('update')
                .limit(1);
            if (!attempt) return null;
            if (attempt.status === 'confirmed' || attempt.status === 'failed') {
                return { operationId: attempt.operationId, duplicate: true, stage: input.stage };
            }
            if (attempt.status === 'created' && input.succeeded) {
                await tx
                    .update(table)
                    .set({
                        status: 'submitted',
                        providerTransactionId: input.providerTransactionId,
                        txHash: input.txHash,
                        updatedAt: new Date().toISOString(),
                    })
                    .where(eq(table.id, attempt.id));
            }
            await tx
                .update(table)
                .set({
                    status: input.succeeded ? 'confirmed' : 'failed',
                    providerTransactionId: input.providerTransactionId,
                    txHash: input.txHash,
                    failureReason: input.failureReason ?? null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(table.id, attempt.id));

            if (!input.succeeded) {
                if (input.stage === 'source-debit') {
                    await tx
                        .update(savingsLedger)
                        .set({
                            status: 'failed',
                            failureReason: input.failureReason ?? 'source debit failed',
                        })
                        .where(
                            and(
                                eq(savingsLedger.id, attempt.operationId),
                                eq(savingsLedger.status, 'source_debit_pending')
                            )
                        );
                    await tx
                        .update(savingsTreasuryReservations)
                        .set({ status: 'released', updatedAt: new Date().toISOString() })
                        .where(eq(savingsTreasuryReservations.operationId, attempt.operationId));
                    await tx
                        .update(savingsMutationLeases)
                        .set({ status: 'released', updatedAt: new Date().toISOString() })
                        .where(
                            and(
                                eq(savingsMutationLeases.operationType, 'deposit'),
                                eq(savingsMutationLeases.operationId, attempt.operationId),
                                eq(savingsMutationLeases.status, 'active')
                            )
                        );
                } else if (input.terminalFailure !== false) {
                    const expectedStatus =
                        input.stage === 'stellar-credit'
                            ? 'stellar_credit_pending'
                            : 'stake_pending';
                    const [failedOperation] = await tx
                        .update(savingsLedger)
                        .set({
                            status: 'failed',
                            failureReason:
                                input.failureReason ?? `${input.stage} failed terminally`,
                            updatedAt: new Date().toISOString(),
                        })
                        .where(
                            and(
                                eq(savingsLedger.id, attempt.operationId),
                                eq(savingsLedger.status, expectedStatus)
                            )
                        )
                        .returning({ id: savingsLedger.id });
                    if (failedOperation) {
                        await tx
                            .update(savingsMutationLeases)
                            .set({ status: 'released', updatedAt: new Date().toISOString() })
                            .where(
                                and(
                                    eq(savingsMutationLeases.operationType, 'deposit'),
                                    eq(savingsMutationLeases.operationId, attempt.operationId),
                                    eq(savingsMutationLeases.status, 'active')
                                )
                            );
                    }
                }
                return { operationId: attempt.operationId, duplicate: false, stage: input.stage };
            }

            let sourceDebitNextStatus: 'source_debited' | 'address_preparation_pending' =
                'source_debited';
            if (input.stage === 'source-debit') {
                const [operation] = await tx
                    .select({ fundingRoute: savingsLedger.fundingRoute })
                    .from(savingsLedger)
                    .where(eq(savingsLedger.id, attempt.operationId))
                    .limit(1);
                if (operation?.fundingRoute === 'stellar_direct') {
                    sourceDebitNextStatus = 'address_preparation_pending';
                }
            }
            const nextStatus =
                input.stage === 'source-debit'
                    ? sourceDebitNextStatus
                    : input.stage === 'stellar-credit'
                      ? 'stellar_credited'
                      : 'active';
            await tx
                .update(savingsLedger)
                .set({ status: nextStatus, updatedAt: new Date().toISOString() })
                .where(eq(savingsLedger.id, attempt.operationId));
            if (input.stage === 'stake') {
                await tx
                    .update(savingsTreasuryReservations)
                    .set({ status: 'consumed', updatedAt: new Date().toISOString() })
                    .where(eq(savingsTreasuryReservations.operationId, attempt.operationId));
                const [operation] = await tx
                    .select({ accountId: savingsLedger.accountId })
                    .from(savingsLedger)
                    .where(eq(savingsLedger.id, attempt.operationId))
                    .limit(1);
                if (operation) {
                    await tx
                        .update(savingsAccounts)
                        .set({ status: 'active', updatedAt: new Date().toISOString() })
                        .where(eq(savingsAccounts.id, operation.accountId));
                }
                await tx
                    .update(savingsMutationLeases)
                    .set({ status: 'released', updatedAt: new Date().toISOString() })
                    .where(
                        and(
                            eq(savingsMutationLeases.operationType, 'deposit'),
                            eq(savingsMutationLeases.operationId, attempt.operationId),
                            eq(savingsMutationLeases.status, 'active')
                        )
                    );
            }
            return { operationId: attempt.operationId, duplicate: false, stage: input.stage };
        });
    }

    async prepareWithdrawal(input: {
        accountId: string;
        mode: 'partial' | 'full';
        amountUsdc: string | null;
        quotedPositionUsdc: string;
        estimatedNetworkFeeXlm: string | null;
        maxNetworkFeeXlm: string;
        estimatedFeeUsdc: string | null;
        maxFeeUsdc: string;
        feePayerWalletId: string;
        feePayerAddress: string;
        destinationChain: 'Base' | 'Solana';
        destinationAddressId: string;
        destinationAddress: string;
        stellarTreasuryAddressId: string;
        stellarTreasuryAddress: string;
        payoutTreasuryAddressId: string;
        payoutTreasuryAddress: string;
        utilizationAtQuote: string;
        expiresAt: string;
    }) {
        return db.transaction(async (tx) => {
            const [account] = await tx
                .select({ id: savingsAccounts.id })
                .from(savingsAccounts)
                .where(eq(savingsAccounts.id, input.accountId))
                .for('update')
                .limit(1);
            if (!account) {
                throw new SavingsInvariantError({
                    message: 'Savings account was not found',
                });
            }
            const now = new Date().toISOString();
            await tx
                .update(savingsWithdrawals)
                .set({ status: 'cancelled', updatedAt: now })
                .where(
                    and(
                        eq(savingsWithdrawals.accountId, input.accountId),
                        eq(savingsWithdrawals.status, 'awaiting_confirmation'),
                        lt(savingsWithdrawals.confirmationExpiresAt, now)
                    )
                );
            const [activeLease] = await tx
                .select({ operationId: savingsMutationLeases.operationId })
                .from(savingsMutationLeases)
                .where(
                    and(
                        eq(savingsMutationLeases.accountId, input.accountId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                )
                .limit(1);
            if (activeLease) {
                throw new SavingsInvariantError({
                    message: 'A savings mutation is already in progress',
                    operationId: activeLease.operationId,
                });
            }
            const [inFlight] = await tx
                .select({ id: savingsWithdrawals.id, status: savingsWithdrawals.status })
                .from(savingsWithdrawals)
                .where(
                    and(
                        eq(savingsWithdrawals.accountId, input.accountId),
                        inArray(savingsWithdrawals.status, [
                            'awaiting_confirmation',
                            'liquidity_pending',
                            'unstake_pending',
                            'fee_collection_pending',
                            'stellar_sweep_pending',
                            'destination_payout_pending',
                        ])
                    )
                )
                .limit(1);
            if (inFlight) {
                throw new SavingsInvariantError({
                    message:
                        inFlight.status === 'awaiting_confirmation'
                            ? 'A savings withdrawal is already awaiting your confirmation'
                            : 'A savings withdrawal is already processing',
                    operationId: inFlight.id,
                });
            }
            const [withdrawal] = await tx
                .insert(savingsWithdrawals)
                .values({
                    accountId: input.accountId,
                    mode: input.mode,
                    amountUsdc: input.amountUsdc,
                    quotedPositionUsdc: input.quotedPositionUsdc,
                    estimatedNetworkFeeXlm: input.estimatedNetworkFeeXlm,
                    maxNetworkFeeXlm: input.maxNetworkFeeXlm,
                    estimatedFeeUsdc: input.estimatedFeeUsdc,
                    maxFeeUsdc: input.maxFeeUsdc,
                    feePayerWalletId: input.feePayerWalletId,
                    feePayerAddress: input.feePayerAddress,
                    destinationChain: input.destinationChain,
                    destinationAddressId: input.destinationAddressId,
                    destinationAddress: input.destinationAddress,
                    stellarTreasuryAddressId: input.stellarTreasuryAddressId,
                    stellarTreasuryAddress: input.stellarTreasuryAddress,
                    payoutTreasuryAddressId: input.payoutTreasuryAddressId,
                    payoutTreasuryAddress: input.payoutTreasuryAddress,
                    utilizationAtQuote: input.utilizationAtQuote,
                    confirmationExpiresAt: input.expiresAt,
                })
                .returning();
            return withdrawal;
        });
    }

    async getWithdrawal(withdrawalId: string) {
        const [row] = await db
            .select({ withdrawal: savingsWithdrawals, account: savingsAccounts })
            .from(savingsWithdrawals)
            .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
            .where(eq(savingsWithdrawals.id, withdrawalId))
            .limit(1);
        return row ?? null;
    }

    async getWithdrawalForUser(withdrawalId: string, userId: string) {
        const row = await this.getWithdrawal(withdrawalId);
        return row?.account.userId === userId ? row : null;
    }

    async confirmWithdrawal(input: {
        withdrawalId: string;
        userId: string;
        liquidityDeadlineAt: string;
        reservationAmountUsdc: string;
        getAvailableDestinationUsdc: () => Promise<string>;
        reservationTtlMinutes?: number;
    }) {
        return db.transaction(async (tx) => {
            const [row] = await tx
                .select({ withdrawal: savingsWithdrawals, account: savingsAccounts })
                .from(savingsWithdrawals)
                .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
                .where(eq(savingsWithdrawals.id, input.withdrawalId))
                .for('update')
                .limit(1);
            if (!row || row.account.userId !== input.userId) {
                throw new SavingsInvariantError({
                    message: 'Savings withdrawal was not found',
                    operationId: input.withdrawalId,
                });
            }
            if (row.withdrawal.status !== 'awaiting_confirmation') {
                return { withdrawal: row.withdrawal, newlyConfirmed: false, expired: false };
            }
            if (new Date(row.withdrawal.confirmationExpiresAt).getTime() <= Date.now()) {
                const [cancelled] = await tx
                    .update(savingsWithdrawals)
                    .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
                    .where(eq(savingsWithdrawals.id, input.withdrawalId))
                    .returning();
                return { withdrawal: cancelled, newlyConfirmed: false, expired: true };
            }
            const [activeLease] = await tx
                .select({ operationId: savingsMutationLeases.operationId })
                .from(savingsMutationLeases)
                .where(
                    and(
                        eq(savingsMutationLeases.accountId, row.account.id),
                        eq(savingsMutationLeases.status, 'active')
                    )
                )
                .limit(1);
            if (activeLease) {
                throw new SavingsInvariantError({
                    message: 'A savings mutation is already in progress',
                    operationId: activeLease.operationId,
                });
            }
            if (
                (row.withdrawal.destinationChain !== 'Base' &&
                    row.withdrawal.destinationChain !== 'Solana') ||
                !row.withdrawal.payoutTreasuryAddressId
            ) {
                throw new SavingsInvariantError({
                    message: 'Withdrawal destination inventory is not configured',
                    operationId: input.withdrawalId,
                });
            }
            await tx.execute(
                sql`SELECT pg_advisory_xact_lock(hashtext(${`savings-withdrawal-${row.withdrawal.destinationChain}`}))`
            );
            const [reserved] = await tx
                .select({ total: sum(savingsWithdrawalReservations.amountUsdc) })
                .from(savingsWithdrawalReservations)
                .where(
                    and(
                        eq(
                            savingsWithdrawalReservations.destinationChain,
                            row.withdrawal.destinationChain
                        ),
                        eq(savingsWithdrawalReservations.status, 'reserved')
                    )
                );
            const available = await input.getAvailableDestinationUsdc();
            if (
                new Decimal(available).minus(reserved?.total ?? '0').lt(input.reservationAmountUsdc)
            ) {
                throw new SavingsInvariantError({
                    message: `Insufficient unreserved ${row.withdrawal.destinationChain} USDC treasury inventory`,
                    operationId: input.withdrawalId,
                    treasuryShortage: {
                        network: row.withdrawal.destinationChain,
                        balanceUsdc: String(available),
                        reservedUsdc: reserved?.total ?? '0',
                        requiredUsdc: input.reservationAmountUsdc,
                    },
                });
            }
            await tx.insert(savingsMutationLeases).values({
                accountId: row.account.id,
                operationType: 'withdrawal',
                operationId: input.withdrawalId,
            });
            const now = new Date();
            await tx.insert(savingsWithdrawalReservations).values({
                operationId: input.withdrawalId,
                destinationChain: row.withdrawal.destinationChain,
                treasuryAddressId: row.withdrawal.payoutTreasuryAddressId,
                amountUsdc: input.reservationAmountUsdc,
                expiresAt: new Date(
                    now.getTime() + (input.reservationTtlMinutes ?? 120) * 60_000
                ).toISOString(),
            });
            const [updated] = await tx
                .update(savingsWithdrawals)
                .set({
                    status: 'liquidity_pending',
                    liquidityDeadlineAt: input.liquidityDeadlineAt,
                    version: sql`${savingsWithdrawals.version} + 1`,
                    updatedAt: now.toISOString(),
                })
                .where(eq(savingsWithdrawals.id, input.withdrawalId))
                .returning();
            return { withdrawal: updated, newlyConfirmed: true, expired: false };
        });
    }

    async cancelWithdrawal(withdrawalId: string, userId: string) {
        return db.transaction(async (tx) => {
            const [row] = await tx
                .select({ withdrawal: savingsWithdrawals, account: savingsAccounts })
                .from(savingsWithdrawals)
                .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
                .where(eq(savingsWithdrawals.id, withdrawalId))
                .for('update')
                .limit(1);
            if (!row || row.account.userId !== userId) return null;
            if (row.withdrawal.status !== 'awaiting_confirmation') return row.withdrawal;
            const [cancelled] = await tx
                .update(savingsWithdrawals)
                .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
                .where(eq(savingsWithdrawals.id, withdrawalId))
                .returning();
            return cancelled;
        });
    }

    async createUnstakeAttempt(
        withdrawalId: string,
        positionBalanceUsdc: string,
        options: { replacement?: boolean } = {}
    ) {
        return db.transaction(async (tx) => {
            const [row] = await tx
                .select()
                .from(savingsWithdrawals)
                .where(eq(savingsWithdrawals.id, withdrawalId))
                .for('update')
                .limit(1);
            const expectedStatus = options.replacement ? 'unstake_pending' : 'liquidity_pending';
            if (!row || row.status !== expectedStatus) return null;

            const [deposits, withdrawals, latestAttempt] = await Promise.all([
                tx
                    .select({ total: sum(savingsLedger.amountUsdc) })
                    .from(savingsLedger)
                    .where(
                        and(
                            eq(savingsLedger.accountId, row.accountId),
                            eq(savingsLedger.status, 'active')
                        )
                    ),
                tx
                    .select({ total: sum(savingsWithdrawals.principalReductionUsdc) })
                    .from(savingsWithdrawals)
                    .where(
                        and(
                            eq(savingsWithdrawals.accountId, row.accountId),
                            eq(savingsWithdrawals.status, 'completed')
                        )
                    ),
                tx
                    .select({
                        attemptIndex: savingsUnstakeAttempts.attemptIndex,
                        status: savingsUnstakeAttempts.status,
                    })
                    .from(savingsUnstakeAttempts)
                    .where(eq(savingsUnstakeAttempts.operationId, withdrawalId))
                    .orderBy(sql`${savingsUnstakeAttempts.attemptIndex} DESC`)
                    .limit(1),
            ]);
            if (options.replacement && latestAttempt[0]?.status !== 'failed') return null;
            const remainingPrincipal = Decimal.max(
                new Decimal(deposits[0]?.total ?? '0').minus(withdrawals[0]?.total ?? '0'),
                0
            );
            const principalReduction = calculateWithdrawalPrincipalReduction({
                mode: row.mode,
                amountUsdc: row.amountUsdc,
                positionBalanceUsdc,
                remainingPrincipalUsdc: remainingPrincipal.toFixed(7),
            });
            const attemptIndex = (latestAttempt[0]?.attemptIndex ?? -1) + 1;
            const [attempt] = await tx
                .insert(savingsUnstakeAttempts)
                .values({
                    operationId: withdrawalId,
                    attemptIndex,
                    reference: `${SAVINGS_UNSTAKE_REFERENCE_PREFIX}${withdrawalId}-${attemptIndex}`,
                    positionBalanceBeforeUsdc: positionBalanceUsdc,
                    principalReductionUsdc: principalReduction,
                })
                .returning();
            await tx
                .update(savingsWithdrawals)
                .set({ status: 'unstake_pending', updatedAt: new Date().toISOString() })
                .where(eq(savingsWithdrawals.id, withdrawalId));
            return attempt;
        });
    }

    async getUnstakeAttempt(withdrawalId: string, attemptIndex: number) {
        const [attempt] = await db
            .select()
            .from(savingsUnstakeAttempts)
            .where(
                and(
                    eq(savingsUnstakeAttempts.operationId, withdrawalId),
                    eq(savingsUnstakeAttempts.attemptIndex, attemptIndex)
                )
            )
            .limit(1);
        return attempt ?? null;
    }

    async markUnstakeAttemptSubmitted(
        attemptId: string,
        providerTransactionId: string,
        txHash: string | null,
        reconciling = false
    ) {
        await db
            .update(savingsUnstakeAttempts)
            .set({
                status: reconciling ? 'reconciling' : 'submitted',
                providerTransactionId,
                txHash,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(savingsUnstakeAttempts.id, attemptId));
    }

    async setWithdrawalFeeCharge(withdrawalId: string, chargedFeeUsdc: string) {
        const [withdrawal] = await db
            .update(savingsWithdrawals)
            .set({ chargedFeeUsdc, updatedAt: new Date().toISOString() })
            .where(
                and(
                    eq(savingsWithdrawals.id, withdrawalId),
                    eq(savingsWithdrawals.status, 'unstake_pending'),
                    sql`${savingsWithdrawals.chargedFeeUsdc} IS NULL`
                )
            )
            .returning();
        if (withdrawal) return withdrawal;
        const existing = await this.getWithdrawal(withdrawalId);
        if (existing?.withdrawal.chargedFeeUsdc === chargedFeeUsdc) return existing.withdrawal;
        return null;
    }

    async failUnstakeAttemptForRetry(attemptId: string, reason: string) {
        await db
            .update(savingsUnstakeAttempts)
            .set({ status: 'failed', failureReason: reason, updatedAt: new Date().toISOString() })
            .where(eq(savingsUnstakeAttempts.id, attemptId));
    }

    async deferWithdrawalForLiquidity(withdrawalId: string) {
        const [withdrawal] = await db
            .update(savingsWithdrawals)
            .set({ status: 'liquidity_pending', updatedAt: new Date().toISOString() })
            .where(
                and(
                    eq(savingsWithdrawals.id, withdrawalId),
                    eq(savingsWithdrawals.status, 'unstake_pending')
                )
            )
            .returning();
        return withdrawal ?? null;
    }

    async expireLiquidityWithdrawal(withdrawalId: string) {
        return db.transaction(async (tx) => {
            const [withdrawal] = await tx
                .update(savingsWithdrawals)
                .set({
                    status: 'cancelled',
                    failureReason: 'Blend liquidity did not recover within one hour',
                    updatedAt: new Date().toISOString(),
                })
                .where(
                    and(
                        eq(savingsWithdrawals.id, withdrawalId),
                        eq(savingsWithdrawals.status, 'liquidity_pending')
                    )
                )
                .returning();
            if (!withdrawal) return null;
            await tx
                .update(savingsMutationLeases)
                .set({ status: 'released', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsMutationLeases.operationType, 'withdrawal'),
                        eq(savingsMutationLeases.operationId, withdrawalId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                );
            await tx
                .update(savingsWithdrawalReservations)
                .set({ status: 'released', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsWithdrawalReservations.operationId, withdrawalId),
                        eq(savingsWithdrawalReservations.status, 'reserved')
                    )
                );
            return withdrawal;
        });
    }

    async failWithdrawal(withdrawalId: string, reason: string) {
        return db.transaction(async (tx) => {
            const [withdrawal] = await tx
                .update(savingsWithdrawals)
                .set({
                    status: 'failed',
                    failureReason: reason,
                    updatedAt: new Date().toISOString(),
                })
                .where(
                    and(
                        eq(savingsWithdrawals.id, withdrawalId),
                        inArray(savingsWithdrawals.status, ['liquidity_pending', 'unstake_pending'])
                    )
                )
                .returning();
            if (!withdrawal) return null;
            await tx
                .update(savingsMutationLeases)
                .set({ status: 'released', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsMutationLeases.operationType, 'withdrawal'),
                        eq(savingsMutationLeases.operationId, withdrawalId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                );
            await tx
                .update(savingsWithdrawalReservations)
                .set({ status: 'released', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsWithdrawalReservations.operationId, withdrawalId),
                        eq(savingsWithdrawalReservations.status, 'reserved')
                    )
                );
            return withdrawal;
        });
    }

    async handleUnstakeEvent(input: {
        reference: string;
        succeeded: boolean;
        providerTransactionId: string;
        txHash: string | null;
        failureReason?: string | null;
    }) {
        return db.transaction(async (tx) => {
            const [attempt] = await tx
                .select()
                .from(savingsUnstakeAttempts)
                .where(eq(savingsUnstakeAttempts.reference, input.reference))
                .for('update')
                .limit(1);
            if (!attempt) return null;
            if (attempt.status === 'confirmed' || attempt.status === 'failed') {
                return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
            }
            if (attempt.status === 'created' && input.succeeded) {
                await tx
                    .update(savingsUnstakeAttempts)
                    .set({
                        status: 'submitted',
                        providerTransactionId: input.providerTransactionId,
                        txHash: input.txHash,
                        updatedAt: new Date().toISOString(),
                    })
                    .where(eq(savingsUnstakeAttempts.id, attempt.id));
            }
            await tx
                .update(savingsUnstakeAttempts)
                .set({
                    status: input.succeeded ? 'confirmed' : 'failed',
                    providerTransactionId: input.providerTransactionId,
                    txHash: input.txHash,
                    failureReason: input.failureReason ?? null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsUnstakeAttempts.id, attempt.id));

            if (!input.succeeded) {
                await tx
                    .update(savingsWithdrawals)
                    .set({
                        status: 'failed',
                        failureReason: input.failureReason ?? 'Blend withdrawal failed',
                        updatedAt: new Date().toISOString(),
                    })
                    .where(eq(savingsWithdrawals.id, attempt.operationId));
                await tx
                    .update(savingsMutationLeases)
                    .set({ status: 'released', updatedAt: new Date().toISOString() })
                    .where(
                        and(
                            eq(savingsMutationLeases.operationType, 'withdrawal'),
                            eq(savingsMutationLeases.operationId, attempt.operationId),
                            eq(savingsMutationLeases.status, 'active')
                        )
                    );
                await tx
                    .update(savingsWithdrawalReservations)
                    .set({ status: 'released', updatedAt: new Date().toISOString() })
                    .where(
                        and(
                            eq(savingsWithdrawalReservations.operationId, attempt.operationId),
                            eq(savingsWithdrawalReservations.status, 'reserved')
                        )
                    );
                return { withdrawalId: attempt.operationId, duplicate: false, completed: false };
            }

            const [currentWithdrawal] = await tx
                .select()
                .from(savingsWithdrawals)
                .where(eq(savingsWithdrawals.id, attempt.operationId))
                .limit(1);
            if (!currentWithdrawal) return null;
            if (currentWithdrawal.destinationChain) {
                if (!currentWithdrawal.chargedFeeUsdc) {
                    throw new Error('Authorized withdrawal fee is missing');
                }
                const grossAmount =
                    currentWithdrawal.mode === 'full'
                        ? attempt.positionBalanceBeforeUsdc
                        : currentWithdrawal.amountUsdc!;
                const payoutAmount = calculateWithdrawalPayoutAmount(
                    grossAmount,
                    currentWithdrawal.chargedFeeUsdc
                );
                const [withdrawal] = await tx
                    .update(savingsWithdrawals)
                    .set({
                        status: 'stellar_sweep_pending',
                        principalReductionUsdc: attempt.principalReductionUsdc,
                        payoutAmountUsdc: payoutAmount,
                        updatedAt: new Date().toISOString(),
                    })
                    .where(
                        and(
                            eq(savingsWithdrawals.id, attempt.operationId),
                            eq(savingsWithdrawals.status, 'unstake_pending')
                        )
                    )
                    .returning();
                if (!withdrawal) {
                    return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
                }
                return {
                    withdrawalId: attempt.operationId,
                    duplicate: false,
                    completed: false,
                    sweepPending: true,
                    mode: withdrawal.mode,
                    amountUsdc: grossAmount,
                    payoutAmountUsdc: payoutAmount,
                };
            }

            const [withdrawal] = await tx
                .update(savingsWithdrawals)
                .set({
                    status: 'fee_collection_pending',
                    updatedAt: new Date().toISOString(),
                })
                .where(
                    and(
                        eq(savingsWithdrawals.id, attempt.operationId),
                        eq(savingsWithdrawals.status, 'unstake_pending')
                    )
                )
                .returning();
            if (!withdrawal) {
                return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
            }
            return {
                withdrawalId: attempt.operationId,
                duplicate: false,
                completed: false,
                feeCollectionPending: true,
                mode: withdrawal.mode,
                amountUsdc:
                    withdrawal.mode === 'full'
                        ? attempt.positionBalanceBeforeUsdc
                        : withdrawal.amountUsdc,
            };
        });
    }

    async createWithdrawalFeeAttempt(withdrawalId: string) {
        return db.transaction(async (tx) => {
            const [withdrawal] = await tx
                .select()
                .from(savingsWithdrawals)
                .where(eq(savingsWithdrawals.id, withdrawalId))
                .for('update')
                .limit(1);
            if (
                !withdrawal ||
                withdrawal.status !== 'fee_collection_pending' ||
                !withdrawal.chargedFeeUsdc
            ) {
                return null;
            }
            const [existing] = await tx
                .select()
                .from(savingsWithdrawalFeeAttempts)
                .where(eq(savingsWithdrawalFeeAttempts.operationId, withdrawalId))
                .orderBy(sql`${savingsWithdrawalFeeAttempts.attemptIndex} DESC`)
                .limit(1);
            if (existing && existing.status !== 'failed') return existing;
            // Five attempts (indices 0-4) is the hard retry limit. Keep the
            // withdrawal and its mutation lease nonterminal for reconciliation
            // instead of creating an unqueued sixth attempt.
            if (existing && existing.attemptIndex >= 4) return null;
            const attemptIndex = (existing?.attemptIndex ?? -1) + 1;
            const [attempt] = await tx
                .insert(savingsWithdrawalFeeAttempts)
                .values({
                    operationId: withdrawalId,
                    attemptIndex,
                    reference: `savings-withdrawal-fee-${withdrawalId}-${attemptIndex}`,
                    amountUsdc: withdrawal.chargedFeeUsdc,
                })
                .returning();
            return attempt;
        });
    }

    async getWithdrawalFeeAttempt(withdrawalId: string, attemptIndex: number) {
        const [attempt] = await db
            .select()
            .from(savingsWithdrawalFeeAttempts)
            .where(
                and(
                    eq(savingsWithdrawalFeeAttempts.operationId, withdrawalId),
                    eq(savingsWithdrawalFeeAttempts.attemptIndex, attemptIndex)
                )
            )
            .limit(1);
        return attempt ?? null;
    }

    async markWithdrawalFeeAttemptSubmitted(
        attemptId: string,
        providerTransactionId: string,
        txHash: string | null,
        reconciling = false
    ) {
        await db
            .update(savingsWithdrawalFeeAttempts)
            .set({
                status: reconciling ? 'reconciling' : 'submitted',
                providerTransactionId,
                txHash,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(savingsWithdrawalFeeAttempts.id, attemptId));
    }

    async handleWithdrawalFeeEvent(input: {
        reference: string;
        succeeded: boolean;
        providerTransactionId: string;
        txHash: string | null;
        failureReason?: string | null;
    }) {
        return db.transaction(async (tx) => {
            const [attempt] = await tx
                .select()
                .from(savingsWithdrawalFeeAttempts)
                .where(eq(savingsWithdrawalFeeAttempts.reference, input.reference))
                .for('update')
                .limit(1);
            if (!attempt) return null;
            if (attempt.status === 'confirmed' || attempt.status === 'failed') {
                return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
            }
            if (attempt.status === 'created' && input.succeeded) {
                await tx
                    .update(savingsWithdrawalFeeAttempts)
                    .set({
                        status: 'submitted',
                        providerTransactionId: input.providerTransactionId,
                        txHash: input.txHash,
                        updatedAt: new Date().toISOString(),
                    })
                    .where(eq(savingsWithdrawalFeeAttempts.id, attempt.id));
            }
            await tx
                .update(savingsWithdrawalFeeAttempts)
                .set({
                    status: input.succeeded ? 'confirmed' : 'failed',
                    providerTransactionId: input.providerTransactionId,
                    txHash: input.txHash,
                    failureReason: input.failureReason ?? null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsWithdrawalFeeAttempts.id, attempt.id));
            if (!input.succeeded) {
                return { withdrawalId: attempt.operationId, duplicate: false, completed: false };
            }
            const [unstake] = await tx
                .select()
                .from(savingsUnstakeAttempts)
                .where(
                    and(
                        eq(savingsUnstakeAttempts.operationId, attempt.operationId),
                        eq(savingsUnstakeAttempts.status, 'confirmed')
                    )
                )
                .orderBy(sql`${savingsUnstakeAttempts.attemptIndex} DESC`)
                .limit(1);
            if (!unstake) throw new Error('Confirmed unstake attempt is missing');
            const [withdrawal] = await tx
                .update(savingsWithdrawals)
                .set({
                    status: 'completed',
                    principalReductionUsdc: unstake.principalReductionUsdc,
                    updatedAt: new Date().toISOString(),
                })
                .where(
                    and(
                        eq(savingsWithdrawals.id, attempt.operationId),
                        eq(savingsWithdrawals.status, 'fee_collection_pending')
                    )
                )
                .returning();
            if (!withdrawal) {
                return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
            }
            await tx
                .update(savingsMutationLeases)
                .set({ status: 'released', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsMutationLeases.operationType, 'withdrawal'),
                        eq(savingsMutationLeases.operationId, attempt.operationId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                );
            await tx
                .update(savingsAccounts)
                .set({
                    status: withdrawal.mode === 'full' ? 'ready' : 'active',
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsAccounts.id, withdrawal.accountId));
            return {
                withdrawalId: attempt.operationId,
                duplicate: false,
                completed: true,
                mode: withdrawal.mode,
                amountUsdc:
                    withdrawal.mode === 'full'
                        ? unstake.positionBalanceBeforeUsdc
                        : withdrawal.amountUsdc,
                feeUsdc: attempt.amountUsdc,
            };
        });
    }

    async createWithdrawalSweepAttempt(withdrawalId: string) {
        return db.transaction(async (tx) => {
            const [withdrawal] = await tx
                .select()
                .from(savingsWithdrawals)
                .where(eq(savingsWithdrawals.id, withdrawalId))
                .for('update')
                .limit(1);
            if (!withdrawal || withdrawal.status !== 'stellar_sweep_pending') return null;
            const [existing] = await tx
                .select()
                .from(savingsWithdrawalSweepAttempts)
                .where(eq(savingsWithdrawalSweepAttempts.operationId, withdrawalId))
                .orderBy(sql`${savingsWithdrawalSweepAttempts.attemptIndex} DESC`)
                .limit(1);
            if (existing && existing.status !== 'failed') return existing;
            if (existing && existing.attemptIndex >= 4) return null;
            const [unstake] = await tx
                .select()
                .from(savingsUnstakeAttempts)
                .where(
                    and(
                        eq(savingsUnstakeAttempts.operationId, withdrawalId),
                        eq(savingsUnstakeAttempts.status, 'confirmed')
                    )
                )
                .orderBy(sql`${savingsUnstakeAttempts.attemptIndex} DESC`)
                .limit(1);
            if (!unstake) throw new Error('Confirmed unstake attempt is missing');
            const amountUsdc =
                withdrawal.mode === 'full'
                    ? unstake.positionBalanceBeforeUsdc
                    : withdrawal.amountUsdc!;
            const attemptIndex = (existing?.attemptIndex ?? -1) + 1;
            const [attempt] = await tx
                .insert(savingsWithdrawalSweepAttempts)
                .values({
                    operationId: withdrawalId,
                    attemptIndex,
                    reference: `${SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX}${withdrawalId}-${attemptIndex}`,
                    amountUsdc,
                })
                .returning();
            return attempt;
        });
    }

    async getWithdrawalSweepAttempt(withdrawalId: string, attemptIndex: number) {
        const [attempt] = await db
            .select()
            .from(savingsWithdrawalSweepAttempts)
            .where(
                and(
                    eq(savingsWithdrawalSweepAttempts.operationId, withdrawalId),
                    eq(savingsWithdrawalSweepAttempts.attemptIndex, attemptIndex)
                )
            )
            .limit(1);
        return attempt ?? null;
    }

    async markWithdrawalSweepAttemptSubmitted(
        attemptId: string,
        providerTransactionId: string,
        txHash: string | null,
        reconciling = false
    ) {
        await db
            .update(savingsWithdrawalSweepAttempts)
            .set({
                status: reconciling ? 'reconciling' : 'submitted',
                providerTransactionId,
                txHash,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(savingsWithdrawalSweepAttempts.id, attemptId));
    }

    async handleWithdrawalSweepEvent(input: {
        reference: string;
        succeeded: boolean;
        providerTransactionId: string;
        txHash: string | null;
        failureReason?: string | null;
    }) {
        return db.transaction(async (tx) => {
            const [attempt] = await tx
                .select()
                .from(savingsWithdrawalSweepAttempts)
                .where(eq(savingsWithdrawalSweepAttempts.reference, input.reference))
                .for('update')
                .limit(1);
            if (!attempt) return null;
            if (attempt.status === 'confirmed' || attempt.status === 'failed') {
                return { withdrawalId: attempt.operationId, duplicate: true, payoutPending: false };
            }
            await tx
                .update(savingsWithdrawalSweepAttempts)
                .set({
                    status: input.succeeded ? 'confirmed' : 'failed',
                    providerTransactionId: input.providerTransactionId,
                    txHash: input.txHash,
                    failureReason: input.failureReason ?? null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsWithdrawalSweepAttempts.id, attempt.id));
            if (!input.succeeded) {
                return {
                    withdrawalId: attempt.operationId,
                    duplicate: false,
                    payoutPending: false,
                };
            }
            const [withdrawal] = await tx
                .update(savingsWithdrawals)
                .set({ status: 'destination_payout_pending', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsWithdrawals.id, attempt.operationId),
                        eq(savingsWithdrawals.status, 'stellar_sweep_pending')
                    )
                )
                .returning();
            return {
                withdrawalId: attempt.operationId,
                duplicate: !withdrawal,
                payoutPending: Boolean(withdrawal),
            };
        });
    }

    async createWithdrawalPayoutAttempt(withdrawalId: string) {
        return db.transaction(async (tx) => {
            const [withdrawal] = await tx
                .select()
                .from(savingsWithdrawals)
                .where(eq(savingsWithdrawals.id, withdrawalId))
                .for('update')
                .limit(1);
            if (
                !withdrawal ||
                withdrawal.status !== 'destination_payout_pending' ||
                !withdrawal.payoutAmountUsdc
            ) {
                return null;
            }
            const [existing] = await tx
                .select()
                .from(savingsWithdrawalPayoutAttempts)
                .where(eq(savingsWithdrawalPayoutAttempts.operationId, withdrawalId))
                .orderBy(sql`${savingsWithdrawalPayoutAttempts.attemptIndex} DESC`)
                .limit(1);
            if (existing && existing.status !== 'failed') return existing;
            if (existing && existing.attemptIndex >= 4) return null;
            const attemptIndex = (existing?.attemptIndex ?? -1) + 1;
            const [attempt] = await tx
                .insert(savingsWithdrawalPayoutAttempts)
                .values({
                    operationId: withdrawalId,
                    attemptIndex,
                    reference: `${SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX}${withdrawalId}-${attemptIndex}`,
                    amountUsdc: withdrawal.payoutAmountUsdc,
                })
                .returning();
            return attempt;
        });
    }

    async getWithdrawalPayoutAttempt(withdrawalId: string, attemptIndex: number) {
        const [attempt] = await db
            .select()
            .from(savingsWithdrawalPayoutAttempts)
            .where(
                and(
                    eq(savingsWithdrawalPayoutAttempts.operationId, withdrawalId),
                    eq(savingsWithdrawalPayoutAttempts.attemptIndex, attemptIndex)
                )
            )
            .limit(1);
        return attempt ?? null;
    }

    async markWithdrawalPayoutAttemptSubmitted(
        attemptId: string,
        providerTransactionId: string,
        txHash: string | null,
        reconciling = false
    ) {
        await db
            .update(savingsWithdrawalPayoutAttempts)
            .set({
                status: reconciling ? 'reconciling' : 'submitted',
                providerTransactionId,
                txHash,
                updatedAt: new Date().toISOString(),
            })
            .where(eq(savingsWithdrawalPayoutAttempts.id, attemptId));
    }

    async handleWithdrawalPayoutEvent(input: {
        reference: string;
        succeeded: boolean;
        providerTransactionId: string;
        txHash: string | null;
        failureReason?: string | null;
    }) {
        return db.transaction(async (tx) => {
            const [attempt] = await tx
                .select()
                .from(savingsWithdrawalPayoutAttempts)
                .where(eq(savingsWithdrawalPayoutAttempts.reference, input.reference))
                .for('update')
                .limit(1);
            if (!attempt) return null;
            if (attempt.status === 'confirmed' || attempt.status === 'failed') {
                return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
            }
            await tx
                .update(savingsWithdrawalPayoutAttempts)
                .set({
                    status: input.succeeded ? 'confirmed' : 'failed',
                    providerTransactionId: input.providerTransactionId,
                    txHash: input.txHash,
                    failureReason: input.failureReason ?? null,
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsWithdrawalPayoutAttempts.id, attempt.id));
            if (!input.succeeded) {
                return { withdrawalId: attempt.operationId, duplicate: false, completed: false };
            }
            const [withdrawal] = await tx
                .update(savingsWithdrawals)
                .set({ status: 'completed', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsWithdrawals.id, attempt.operationId),
                        eq(savingsWithdrawals.status, 'destination_payout_pending')
                    )
                )
                .returning();
            if (!withdrawal) {
                return { withdrawalId: attempt.operationId, duplicate: true, completed: false };
            }
            await tx
                .update(savingsWithdrawalReservations)
                .set({ status: 'consumed', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsWithdrawalReservations.operationId, attempt.operationId),
                        eq(savingsWithdrawalReservations.status, 'reserved')
                    )
                );
            await tx
                .update(savingsMutationLeases)
                .set({ status: 'released', updatedAt: new Date().toISOString() })
                .where(
                    and(
                        eq(savingsMutationLeases.operationType, 'withdrawal'),
                        eq(savingsMutationLeases.operationId, attempt.operationId),
                        eq(savingsMutationLeases.status, 'active')
                    )
                );
            await tx
                .update(savingsAccounts)
                .set({
                    status: withdrawal.mode === 'full' ? 'ready' : 'active',
                    updatedAt: new Date().toISOString(),
                })
                .where(eq(savingsAccounts.id, withdrawal.accountId));
            return {
                withdrawalId: attempt.operationId,
                duplicate: false,
                completed: true,
                mode: withdrawal.mode,
                amountUsdc: withdrawal.payoutAmountUsdc,
                feeUsdc: withdrawal.chargedFeeUsdc,
                destinationChain: withdrawal.destinationChain,
            };
        });
    }

    async markWithdrawalNotificationSent(withdrawalId: string) {
        const [withdrawal] = await db
            .update(savingsWithdrawals)
            .set({
                notificationSentAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            })
            .where(
                and(
                    eq(savingsWithdrawals.id, withdrawalId),
                    inArray(savingsWithdrawals.status, ['completed', 'cancelled', 'failed']),
                    sql`${savingsWithdrawals.notificationSentAt} IS NULL`
                )
            )
            .returning();
        return withdrawal ?? null;
    }

    async releaseTerminalMutationLease(
        operationType: 'deposit' | 'withdrawal',
        operationId: string
    ) {
        const [lease] = await db
            .update(savingsMutationLeases)
            .set({ status: 'released', updatedAt: new Date().toISOString() })
            .where(
                and(
                    eq(savingsMutationLeases.operationType, operationType),
                    eq(savingsMutationLeases.operationId, operationId),
                    eq(savingsMutationLeases.status, 'active')
                )
            )
            .returning();
        return lease ?? null;
    }
}

export const savingsLedgerService = new SavingsLedgerService();
