import { and, inArray, isNull, or, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { db } from '@/db/drizzle';
import { fiatPayoutTransactions } from '@/db/schema/fiat-payout';
import { ProviderConfirmationService } from '@/fx/fiat-payout/provider-confirmation/ProviderConfirmationService';
import { WhatsAppBusinessConfig } from '@/fx/fiat-payout/provider-confirmation/WebhookOrchestrationService';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import type { BlockradarFiatMetadata } from '@/fx/fiat-payout/provider-execution/executors/BlockradarFiatExecutor';
import { BlockradarFiatApiError, REFERENCE_FILTER_IGNORED } from './errors';
import { BlockradarFiatDeps, mapBlockradarFiatStatus, referenceForPayout } from './payout';

const BLOCKRADAR_PROVIDERS = [
    PaymentProcessorId.BLOCKRADAR_USD,
    PaymentProcessorId.BLOCKRADAR_CAD,
    PaymentProcessorId.BLOCKRADAR_GBP,
];
const OPEN_STATUSES = ['processing', 'verifying', 'pending'];
const SWEEP_BATCH = 100;
const SWEEP_PAUSE_MS = 250;

// Failing refunds the user, so "never created" needs repeated evidence, not one empty answer.
export const NOT_FOUND_FAIL_AFTER_MS = 30 * 60 * 1000;
export const NOT_FOUND_MIN_OBSERVATIONS = 3;
// A marker younger than this on a row with no provider is a run still in progress, not a crash.
export const ORPHAN_AFTER_MS = 10 * 60 * 1000;

export type ReconcileResult = {
    applied: boolean;
    reason?: string;
    status?: 'processing' | 'complete' | 'failed';
    rateLimited?: boolean;
};

type Transaction = NonNullable<
    Effect.Effect.Success<ReturnType<FiatPayoutTransactionStorageService['getTransactionById']>>
>;

const isBlockradarProvider = (id: unknown): id is PaymentProcessorId =>
    BLOCKRADAR_PROVIDERS.includes(id as PaymentProcessorId);

const isFilterIgnored = (error: unknown) =>
    error instanceof BlockradarFiatApiError && error.code === REFERENCE_FILTER_IGNORED;

const isRateLimited = (error: unknown) =>
    error instanceof BlockradarFiatApiError &&
    !isFilterIgnored(error) &&
    (error.statusCode === 429 || error.statusCode === 401 || error.outcome === 'not_sent');

const blockradarAttempts = (transaction: Transaction, providerId: PaymentProcessorId) =>
    transaction.providerAttempts.filter((attempt) => attempt.providerId === providerId);

// Any Blockradar id we hold is proof Blockradar accepted the payout.
const knownBlockradarId = (transaction: Transaction, marker?: BlockradarFiatMetadata) =>
    marker?.blockradarTransactionId ??
    transaction.providerAttempts.find(
        (attempt) => isBlockradarProvider(attempt.providerId) && attempt.providerTransactionId
    )?.providerTransactionId;

const everProcessing = (transaction: Transaction) =>
    transaction.providerAttempts.some(
        (attempt) =>
            isBlockradarProvider(attempt.providerId) &&
            (attempt.processingAt != null || attempt.status === 'processing')
    );

// Settles Blockradar payouts that webhooks and verification left open: in-doubt executes reset to
// `pending`, `verifying` after verification gave up, and confirmations lost with their webhook.
export class BlockradarFiatReconcilerService extends Effect.Service<BlockradarFiatReconcilerService>()(
    'fx/BlockradarFiatReconcilerService',
    {
        effect: Effect.gen(function* () {
            const { client, recordNotFound, clearNotFound } = yield* BlockradarFiatDeps;
            const confirmationService = yield* ProviderConfirmationService;
            const storage = yield* FiatPayoutTransactionStorageService;
            const { businessPhoneNumberId } = yield* WhatsAppBusinessConfig;

            // applyConfirmation needs a matching attempt once a payout has several; an attempt that already
            // carries a provider id is never re-labelled.
            const matchAttempt = (
                transaction: Transaction,
                providerId: PaymentProcessorId,
                providerTransactionId: string
            ) =>
                Effect.gen(function* () {
                    const attempts = blockradarAttempts(transaction, providerId);
                    if (attempts.some((a) => a.providerTransactionId === providerTransactionId)) {
                        return true;
                    }
                    const unlabelled = attempts.filter((a) => !a.providerTransactionId);
                    if (unlabelled.length === 0) return attempts.length === 1;
                    const latest = unlabelled.reduce((a, b) =>
                        new Date(a.attemptedAt) > new Date(b.attemptedAt) ? a : b
                    );
                    yield* storage.updateProviderAttempt(
                        transaction.transactionId,
                        providerId,
                        latest.attemptedAt,
                        { providerTransactionId }
                    );
                    return true;
                });

            const apply = (
                transaction: Transaction,
                providerId: PaymentProcessorId,
                found: {
                    id: string;
                    status: string;
                    processingStatus?: string | null;
                    processingReason?: string | null;
                },
                now: Date
            ) =>
                Effect.gen(function* () {
                    // Once Blockradar has shown the payout, its id is kept and earlier misses no longer count.
                    yield* Effect.promise(() => clearNotFound(transaction.transactionId));
                    const matched = yield* matchAttempt(transaction, providerId, found.id);
                    const status = mapBlockradarFiatStatus(found);
                    if (status === 'processing' && transaction.status !== 'pending') {
                        return {
                            applied: false,
                            reason: 'still_processing',
                            status,
                        } satisfies ReconcileResult;
                    }
                    if (!matched) {
                        yield* Effect.logError(
                            '[PAYOUT_MANUAL_REVIEW] Blockradar payout has no matching attempt',
                            {
                                transactionId: transaction.transactionId,
                                blockradarTransactionId: found.id,
                            }
                        );
                        return { applied: false, reason: 'no_attempt' } satisfies ReconcileResult;
                    }
                    yield* confirmationService.applyConfirmation(
                        transaction.transactionId,
                        {
                            providerId,
                            providerTransactionId: found.id,
                            status,
                            confirmedAt: now,
                            confirmationMethod: 'poll',
                            providerMessage: found.processingReason ?? found.status,
                        },
                        businessPhoneNumberId,
                        { requiresVerification: false }
                    );
                    return { applied: true, status } satisfies ReconcileResult;
                });

            const readById = (
                transaction: Transaction,
                providerId: PaymentProcessorId,
                knownId: string,
                now: Date
            ) =>
                Effect.gen(function* () {
                    const byId = yield* Effect.either(
                        Effect.tryPromise({
                            try: () => client.getTransaction(knownId),
                            catch: (error) => error,
                        })
                    );
                    if (byId._tag === 'Right') {
                        return yield* apply(transaction, providerId, byId.right, now);
                    }
                    yield* Effect.logError(
                        '[PAYOUT_MANUAL_REVIEW] Blockradar payout has an id but cannot be read',
                        {
                            transactionId: transaction.transactionId,
                            blockradarTransactionId: knownId,
                        }
                    );
                    return {
                        applied: false,
                        reason: 'known_id_unreadable',
                        rateLimited: isRateLimited(byId.left),
                    } satisfies ReconcileResult;
                });

            const reconcileTransaction = (transactionId: string, now: Date = new Date()) =>
                Effect.gen(function* () {
                    const transaction = yield* storage.getTransactionById(transactionId);
                    if (!transaction || !OPEN_STATUSES.includes(transaction.status)) {
                        return { applied: false, reason: 'not_open' } satisfies ReconcileResult;
                    }
                    const marker = (transaction.metadata ?? {}).blockradarFiat as
                        | BlockradarFiatMetadata
                        | undefined;
                    const providerId = transaction.currentProvider;
                    const markerAge = marker?.executeAttemptedAt
                        ? now.getTime() - Date.parse(marker.executeAttemptedAt)
                        : undefined;
                    if (
                        providerId == null &&
                        markerAge !== undefined &&
                        markerAge < ORPHAN_AFTER_MS
                    ) {
                        return { applied: false, reason: 'executing' } satisfies ReconcileResult;
                    }
                    const orphan = providerId == null && markerAge !== undefined;
                    if (!orphan && !isBlockradarProvider(providerId)) {
                        return {
                            applied: false,
                            reason: 'not_blockradar',
                        } satisfies ReconcileResult;
                    }
                    const knownId = knownBlockradarId(transaction, marker);

                    const reference = referenceForPayout(transactionId);
                    const lookup = yield* Effect.either(
                        Effect.tryPromise({
                            try: () => client.findTransactionByReference(reference),
                            catch: (error) => error,
                        })
                    );
                    if (lookup._tag === 'Left') {
                        if (isFilterIgnored(lookup.left)) {
                            yield* Effect.logError(
                                '[PAYOUT_MANUAL_REVIEW] Blockradar ignored the reference filter',
                                { transactionId }
                            );
                        } else {
                            yield* Effect.logWarning('Blockradar reconcile lookup failed', {
                                transactionId,
                            });
                        }
                        if (knownId && isBlockradarProvider(providerId)) {
                            return yield* readById(transaction, providerId, knownId, now);
                        }
                        return {
                            applied: false,
                            reason: 'lookup_failed',
                            rateLimited: isRateLimited(lookup.left),
                        } satisfies ReconcileResult;
                    }

                    // A crash between execute and the attempt write leaves no provider on the row: surface it, never settle it.
                    if (orphan) {
                        if (lookup.right) {
                            yield* Effect.logError(
                                '[PAYOUT_MANUAL_REVIEW] Blockradar payout exists for a payout with no provider attempt',
                                { transactionId, blockradarTransactionId: lookup.right.id }
                            );
                        }
                        return { applied: false, reason: 'orphan' } satisfies ReconcileResult;
                    }
                    if (!isBlockradarProvider(providerId)) {
                        return {
                            applied: false,
                            reason: 'not_blockradar',
                        } satisfies ReconcileResult;
                    }

                    if (lookup.right)
                        return yield* apply(transaction, providerId, lookup.right, now);
                    if (knownId) return yield* readById(transaction, providerId, knownId, now);

                    if (!marker?.executeAttemptedAt) {
                        return {
                            applied: false,
                            reason: 'never_executed',
                        } satisfies ReconcileResult;
                    }
                    if (transaction.status === 'processing' || everProcessing(transaction)) {
                        yield* Effect.logError(
                            '[PAYOUT_MANUAL_REVIEW] Blockradar payout was accepted but is not found by reference',
                            { transactionId }
                        );
                        return {
                            applied: false,
                            reason: 'accepted_not_found',
                        } satisfies ReconcileResult;
                    }

                    // Only misses since the latest execute attempt count; a re-run starts the evidence afresh.
                    const executedAt = Date.parse(marker.executeAttemptedAt);
                    const observations = (yield* Effect.promise(() =>
                        recordNotFound(transactionId, now)
                    )).filter((at) => Date.parse(at) >= executedAt);
                    const firstSeen = Math.min(...observations.map((at) => Date.parse(at)));
                    const settled =
                        now.getTime() - executedAt >= NOT_FOUND_FAIL_AFTER_MS &&
                        observations.length >= NOT_FOUND_MIN_OBSERVATIONS &&
                        now.getTime() - firstSeen >= NOT_FOUND_FAIL_AFTER_MS;
                    if (!settled)
                        return { applied: false, reason: 'waiting' } satisfies ReconcileResult;

                    // Blockradar never had this payout: failing it refunds the user without risk of a later payout.
                    if (!(yield* matchAttempt(transaction, providerId, ''))) {
                        return { applied: false, reason: 'no_attempt' } satisfies ReconcileResult;
                    }
                    yield* confirmationService.applyConfirmation(
                        transactionId,
                        {
                            providerId,
                            providerTransactionId: '',
                            status: 'failed',
                            confirmedAt: now,
                            confirmationMethod: 'poll',
                            providerErrorCode: 'BLOCKRADAR_PAYOUT_NOT_FOUND',
                            providerMessage: 'Blockradar has no payout for this reference',
                        },
                        businessPhoneNumberId,
                        { requiresVerification: false }
                    );
                    return { applied: true, status: 'failed' } satisfies ReconcileResult;
                });

            const sweep = () =>
                Effect.gen(function* () {
                    const rows = yield* Effect.tryPromise({
                        try: () =>
                            db
                                .select({ transactionId: fiatPayoutTransactions.transactionId })
                                .from(fiatPayoutTransactions)
                                .where(
                                    and(
                                        inArray(fiatPayoutTransactions.status, OPEN_STATUSES),
                                        or(
                                            inArray(
                                                fiatPayoutTransactions.currentProvider,
                                                BLOCKRADAR_PROVIDERS
                                            ),
                                            and(
                                                isNull(fiatPayoutTransactions.currentProvider),
                                                sql`(${fiatPayoutTransactions.metadata}::jsonb)->'blockradarFiat'->>'executeAttemptedAt' IS NOT NULL`
                                            )
                                        )
                                    )
                                )
                                // Random order: payouts that stay in flight for a day must not starve newer ones.
                                .orderBy(sql`random()`)
                                .limit(SWEEP_BATCH),
                        catch: (error) =>
                            new Error(
                                `Blockradar sweep query failed: ${error instanceof Error ? error.message : String(error)}`
                            ),
                    });

                    let applied = 0;
                    for (const row of rows) {
                        const result = yield* Effect.either(
                            reconcileTransaction(row.transactionId)
                        );
                        if (result._tag === 'Right' && result.right.applied) applied += 1;
                        if (result._tag === 'Left') {
                            yield* Effect.logWarning('Blockradar reconcile failed', {
                                transactionId: row.transactionId,
                            });
                        }
                        // Rate limits feed the circuit breaker every Blockradar operation shares; back off for this round.
                        if (
                            result._tag === 'Right' &&
                            (result.right as ReconcileResult).rateLimited
                        )
                            break;
                        yield* Effect.sleep(SWEEP_PAUSE_MS);
                    }
                    yield* Effect.logInfo('Blockradar reconciler sweep finished', {
                        scanned: rows.length,
                        applied,
                    });
                    return { scanned: rows.length, applied };
                });

            return { reconcileTransaction, sweep };
        }),
        dependencies: [],
    }
) {}
