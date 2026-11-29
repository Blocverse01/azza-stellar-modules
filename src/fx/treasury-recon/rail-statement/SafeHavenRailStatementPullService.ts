import {
    SAFEHAVEN_COLLECTION_ACCOUNT_NUMBER,
    SAFEHAVEN_PAYOUT_ACCOUNT_NUMBER,
} from '@/app/NigeriaBanks/SafeHaven/constants';
import { DatabaseError } from '@/fx/shared/errors';
import {
    SafeHavenConfig,
    SafeHavenError,
    SafeHavenPayoutService,
} from '@/fx/safehaven/SafeHavenPayoutService';
import type {
    SafeHavenStatementListItem,
    SafeHavenTransferListItem,
    SafeHavenTransferType,
} from '@/fx/safehaven/types';
import { Effect } from 'effect';
import { assertLagosDate, lagosRailPullWindow, todayLagosDate } from './dates';
import {
    SAFEHAVEN_RAIL,
    STATEMENT_SOURCE,
    TRANSFERS_SOURCE,
    maskAccountLast4,
    normalizeSafeHavenStatement,
    normalizeSafeHavenTransfer,
    type SafeHavenAzzaAccountTag,
} from './normalize';
import { PersistRailStatementResult, RailStatementStore } from './store';

export interface SafeHavenRailPullRequest {
    reconDate?: string;
    lookbackDays?: number;
    type?: 'Outwards' | 'Inwards';
    includeStatement?: boolean;
    accountId?: string;
}

export interface SafeHavenCollectionPullResult {
    skipped: boolean;
    skipReason: string | null;
    accountRole: 'collection';
    accountNumberLast4: string | null;
    inwards: PersistRailStatementResult | null;
    inwardsError: string | null;
    statement: PersistRailStatementResult | null;
    statementError: string | null;
}

export interface SafeHavenRailPullResult {
    reconDate: string;
    fromDate: string;
    toDate: string;
    lookbackDays: number;
    transfers: PersistRailStatementResult;
    statement: PersistRailStatementResult | null;
    statementError: string | null;
    payoutInwards: PersistRailStatementResult | null;
    payoutInwardsError: string | null;
    collection: SafeHavenCollectionPullResult;
}

const skippedCollection = (
    accountNumberLast4: string | null,
    skipReason: string
): SafeHavenCollectionPullResult => ({
    skipped: true,
    skipReason,
    accountRole: 'collection',
    accountNumberLast4,
    inwards: null,
    inwardsError: null,
    statement: null,
    statementError: null,
});

export class SafeHavenRailStatementPullService extends Effect.Service<SafeHavenRailStatementPullService>()(
    'fx/treasury-recon/SafeHavenRailStatementPullService',
    {
        effect: Effect.gen(function* () {
            const safeHaven = yield* SafeHavenPayoutService;
            const store = yield* RailStatementStore;
            const config = yield* SafeHavenConfig;

            const pullForLagosDay = (
                request: SafeHavenRailPullRequest = {}
            ): Effect.Effect<SafeHavenRailPullResult, SafeHavenError | DatabaseError> =>
                Effect.gen(function* () {
                    const reconDate = yield* Effect.try({
                        try: () => assertLagosDate(request.reconDate ?? todayLagosDate()),
                        catch: (error) =>
                            new SafeHavenError(
                                error instanceof Error ? error.message : 'Invalid Lagos date',
                                'INVALID_RECON_DATE',
                                error
                            ),
                    });
                    const window = lagosRailPullWindow(reconDate, request.lookbackDays);
                    const payoutAccountId = request.accountId ?? config.accountId;
                    const payoutAccountNumber =
                        config.accountNumber || SAFEHAVEN_PAYOUT_ACCOUNT_NUMBER;
                    const collectionAccountNumber =
                        config.collectionAccountNumber || SAFEHAVEN_COLLECTION_ACCOUNT_NUMBER;
                    const payoutTag: SafeHavenAzzaAccountTag = {
                        role: 'payout_main',
                        accountId: payoutAccountId,
                        accountNumberLast4: maskAccountLast4(payoutAccountNumber) ?? '6117',
                    };
                    const includeStatement = request.includeStatement !== false;

                    const persistTransfers = (
                        accountId: string,
                        tag: SafeHavenAzzaAccountTag,
                        type: SafeHavenTransferType,
                        items: SafeHavenTransferListItem[],
                        rawPages: unknown[]
                    ) =>
                        store.persistPull({
                            rail: SAFEHAVEN_RAIL,
                            source: TRANSFERS_SOURCE,
                            accountId,
                            reconDate,
                            fromDate: window.fromDate,
                            toDate: window.toDate,
                            lookbackDays: window.lookbackDays,
                            transferType: type,
                            statusFilter: null,
                            rawPages,
                            rows: items.map((item) => normalizeSafeHavenTransfer(item, tag)),
                        });

                    const persistStatement = (
                        accountId: string,
                        tag: SafeHavenAzzaAccountTag,
                        items: SafeHavenStatementListItem[],
                        rawPages: unknown[]
                    ) =>
                        store.persistPull({
                            rail: SAFEHAVEN_RAIL,
                            source: STATEMENT_SOURCE,
                            accountId,
                            reconDate,
                            fromDate: window.fromDate,
                            toDate: window.toDate,
                            lookbackDays: window.lookbackDays,
                            transferType: null,
                            statusFilter: null,
                            rawPages,
                            rows: items.map((item) => normalizeSafeHavenStatement(item, tag)),
                        });

                    const softStatement = (
                        accountId: string,
                        tag: SafeHavenAzzaAccountTag,
                        logLabel: string
                    ): Effect.Effect<
                        {
                            statement: PersistRailStatementResult | null;
                            statementError: string | null;
                        },
                        never
                    > =>
                        Effect.gen(function* () {
                            if (!includeStatement) {
                                return { statement: null, statementError: null };
                            }
                            const result = yield* Effect.either(
                                Effect.gen(function* () {
                                    const statements = yield* safeHaven.listAllAccountStatements({
                                        accountId,
                                        fromDate: window.fromDate,
                                        toDate: window.toDate,
                                    });
                                    return yield* persistStatement(
                                        accountId,
                                        tag,
                                        statements.items,
                                        statements.pages.map((page) => page.raw)
                                    );
                                })
                            );
                            if (result._tag === 'Left') {
                                yield* Effect.logWarning(logLabel, {
                                    reconDate,
                                    accountNumberLast4: tag.accountNumberLast4,
                                    accountRole: tag.role,
                                    error: result.left.message,
                                });
                                return { statement: null, statementError: result.left.message };
                            }
                            return { statement: result.right, statementError: null };
                        });

                    const softInwards = (
                        accountId: string,
                        tag: SafeHavenAzzaAccountTag,
                        logLabel: string
                    ): Effect.Effect<
                        { inwards: PersistRailStatementResult | null; inwardsError: string | null },
                        never
                    > =>
                        Effect.gen(function* () {
                            const result = yield* Effect.either(
                                Effect.gen(function* () {
                                    const collected = yield* safeHaven.listAllTransfers({
                                        accountId,
                                        fromDate: window.fromDate,
                                        toDate: window.toDate,
                                        type: 'Inwards',
                                    });
                                    return yield* persistTransfers(
                                        accountId,
                                        tag,
                                        'Inwards',
                                        collected.items,
                                        collected.pages.map((page) => page.raw)
                                    );
                                })
                            );
                            if (result._tag === 'Left') {
                                yield* Effect.logWarning(logLabel, {
                                    reconDate,
                                    accountNumberLast4: tag.accountNumberLast4,
                                    accountRole: tag.role,
                                    error: result.left.message,
                                });
                                return { inwards: null, inwardsError: result.left.message };
                            }
                            return { inwards: result.right, inwardsError: null };
                        });

                    const resolveCollectionAccountId = (): Effect.Effect<string | null, never> =>
                        Effect.gen(function* () {
                            const configured = config.collectionAccountId?.trim();
                            if (configured) return configured;

                            const lookup = yield* Effect.either(
                                safeHaven.findAccountIdByNumber(collectionAccountNumber)
                            );
                            if (lookup._tag === 'Right' && lookup.right) {
                                return lookup.right;
                            }
                            yield* Effect.logWarning(
                                'SafeHaven collection accountId unset; skipping collection pull',
                                {
                                    reconDate,
                                    accountNumberLast4: maskAccountLast4(collectionAccountNumber),
                                    lookupError:
                                        lookup._tag === 'Left' ? lookup.left.message : null,
                                }
                            );
                            return null;
                        });

                    // Full provider window — do not filter by Azza paymentReference/sessionId.
                    const outwardsType: SafeHavenTransferType = request.type ?? 'Outwards';
                    const collected = yield* safeHaven.listAllTransfers({
                        accountId: payoutAccountId,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        type: outwardsType,
                    });

                    const transfers = yield* persistTransfers(
                        payoutAccountId,
                        payoutTag,
                        outwardsType,
                        collected.items,
                        collected.pages.map((page) => page.raw)
                    );

                    const payoutStatement = yield* softStatement(
                        payoutAccountId,
                        payoutTag,
                        'SafeHaven statement pull failed; transfers persisted'
                    );

                    const payoutInwards =
                        outwardsType === 'Inwards'
                            ? { inwards: transfers, inwardsError: null }
                            : yield* softInwards(
                                  payoutAccountId,
                                  payoutTag,
                                  'SafeHaven payout inwards pull failed; outwards persisted'
                              );

                    const collectionAccountId = yield* resolveCollectionAccountId();
                    const collectionLast4 = maskAccountLast4(collectionAccountNumber);
                    let collection: SafeHavenCollectionPullResult;
                    if (!collectionAccountId) {
                        collection = skippedCollection(
                            collectionLast4,
                            'collection_account_id_unset'
                        );
                    } else {
                        const collectionTag: SafeHavenAzzaAccountTag = {
                            role: 'collection',
                            accountId: collectionAccountId,
                            accountNumberLast4: collectionLast4 ?? '6023',
                        };
                        const collectionStatement = yield* softStatement(
                            collectionAccountId,
                            collectionTag,
                            'SafeHaven collection statement pull failed; payout pull kept'
                        );
                        const collectionInwards = yield* softInwards(
                            collectionAccountId,
                            collectionTag,
                            'SafeHaven collection inwards pull failed; payout pull kept'
                        );
                        collection = {
                            skipped: false,
                            skipReason: null,
                            accountRole: 'collection',
                            accountNumberLast4: collectionLast4,
                            inwards: collectionInwards.inwards,
                            inwardsError: collectionInwards.inwardsError,
                            statement: collectionStatement.statement,
                            statementError: collectionStatement.statementError,
                        };
                    }

                    return {
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        transfers,
                        statement: payoutStatement.statement,
                        statementError: payoutStatement.statementError,
                        payoutInwards: outwardsType === 'Inwards' ? null : payoutInwards.inwards,
                        payoutInwardsError:
                            outwardsType === 'Inwards' ? null : payoutInwards.inwardsError,
                        collection,
                    };
                });

            return { pullForLagosDay };
        }),
        dependencies: [],
    }
) {}
