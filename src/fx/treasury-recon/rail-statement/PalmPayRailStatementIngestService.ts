import { DatabaseError } from '@/fx/shared/errors';
import { Effect } from 'effect';
import {
    PALMPAY_T_PLUS_N_DAYS,
    assertLagosDate,
    lagosRailPullWindow,
    todayLagosDate,
} from './dates';
import { PALMPAY_RAIL, STATEMENT_SOURCE, normalizePalmPayStatementRow } from './normalize';
import { PalmPayStatementError, parsePalmPayCsv } from './parsePalmPayCsv';
import { PersistRailStatementResult, RailStatementStore } from './store';

export interface PalmPayRailIngestRequest {
    csvText: string;
    reconDate?: string;
    lookbackDays?: number;
}

export interface PalmPayRailIngestResult {
    reconDate: string;
    fromDate: string;
    toDate: string;
    lookbackDays: number;
    recognizedFields: string[];
    statement: PersistRailStatementResult;
}

export class PalmPayRailStatementIngestService extends Effect.Service<PalmPayRailStatementIngestService>()(
    'fx/treasury-recon/PalmPayRailStatementIngestService',
    {
        effect: Effect.gen(function* () {
            const store = yield* RailStatementStore;

            const ingestForLagosDay = (
                request: PalmPayRailIngestRequest
            ): Effect.Effect<PalmPayRailIngestResult, PalmPayStatementError | DatabaseError> =>
                Effect.gen(function* () {
                    const reconDate = yield* Effect.try({
                        try: () => assertLagosDate(request.reconDate ?? todayLagosDate()),
                        catch: (error) =>
                            new PalmPayStatementError({
                                message:
                                    error instanceof Error ? error.message : 'Invalid Lagos date',
                                code: 'INVALID_RECON_DATE',
                            }),
                    });
                    const window = lagosRailPullWindow(
                        reconDate,
                        request.lookbackDays ?? PALMPAY_T_PLUS_N_DAYS
                    );
                    const parsed = yield* Effect.try({
                        try: () => parsePalmPayCsv(request.csvText),
                        catch: (error) =>
                            error instanceof PalmPayStatementError
                                ? error
                                : new PalmPayStatementError({
                                      message:
                                          error instanceof Error
                                              ? error.message
                                              : 'CSV parse failed',
                                      code: 'CSV_PARSE_FAILED',
                                  }),
                    });

                    const statement = yield* store.persistPull({
                        rail: PALMPAY_RAIL,
                        source: STATEMENT_SOURCE,
                        accountId: null,
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        transferType: 'Outwards',
                        statusFilter: null,
                        rawPages: [
                            {
                                kind: 'csv',
                                headers: parsed.headers,
                                rows: parsed.rows,
                            },
                        ],
                        rows: parsed.rows.map((row) => normalizePalmPayStatementRow(row)),
                    });

                    return {
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        recognizedFields: parsed.recognizedFields,
                        statement,
                    };
                });

            return { ingestForLagosDay };
        }),
        dependencies: [],
    }
) {}
