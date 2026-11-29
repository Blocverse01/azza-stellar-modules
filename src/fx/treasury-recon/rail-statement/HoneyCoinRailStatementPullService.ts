import { DatabaseError } from '@/fx/shared/errors';
import {
    HoneyCoinConfig,
    HoneyCoinError,
    HoneyCoinPayoutService,
} from '@/fx/honeycoin/HoneyCoinPayoutService';
import { Effect } from 'effect';
import {
    assertLagosDate,
    HONEYCOIN_T_PLUS_N_DAYS,
    lagosRailPullWindow,
    todayLagosDate,
} from './dates';
import { HONEYCOIN_RAIL, TRANSACTIONS_SOURCE, normalizeHoneyCoinTransaction } from './normalize';
import { PersistRailStatementResult, RailStatementStore } from './store';

export interface HoneyCoinRailPullRequest {
    reconDate?: string;
    lookbackDays?: number;
}

export interface HoneyCoinRailPullResult {
    reconDate: string;
    fromDate: string;
    toDate: string;
    lookbackDays: number;
    transactions: PersistRailStatementResult;
}

export class HoneyCoinRailStatementPullService extends Effect.Service<HoneyCoinRailStatementPullService>()(
    'fx/treasury-recon/HoneyCoinRailStatementPullService',
    {
        effect: Effect.gen(function* () {
            const honeyCoin = yield* HoneyCoinPayoutService;
            const store = yield* RailStatementStore;
            const config = yield* HoneyCoinConfig;

            const pullForLagosDay = (
                request: HoneyCoinRailPullRequest = {}
            ): Effect.Effect<HoneyCoinRailPullResult, HoneyCoinError | DatabaseError> =>
                Effect.gen(function* () {
                    const reconDate = yield* Effect.try({
                        try: () => assertLagosDate(request.reconDate ?? todayLagosDate()),
                        catch: (error) =>
                            new HoneyCoinError({
                                message:
                                    error instanceof Error ? error.message : 'Invalid Lagos date',
                                code: 'INVALID_RECON_DATE',
                                context: error,
                            }),
                    });
                    const window = lagosRailPullWindow(
                        reconDate,
                        request.lookbackDays ?? HONEYCOIN_T_PLUS_N_DAYS
                    );

                    // Full account list — do not filter by Azza externalReference on the primary pull.
                    const collected = yield* honeyCoin.listAllTransactions({
                        startDate: window.fromDate,
                        endDate: window.toDate,
                    });

                    const transactions = yield* store.persistPull({
                        rail: HONEYCOIN_RAIL,
                        source: TRANSACTIONS_SOURCE,
                        accountId: null,
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        transferType: null,
                        statusFilter: null,
                        rawPages: collected.pages.map((page) => page.raw),
                        rows: collected.items.map((item) =>
                            normalizeHoneyCoinTransaction(item, config.referencePrefix)
                        ),
                    });

                    return {
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        transactions,
                    };
                });

            return { pullForLagosDay };
        }),
        dependencies: [],
    }
) {}
