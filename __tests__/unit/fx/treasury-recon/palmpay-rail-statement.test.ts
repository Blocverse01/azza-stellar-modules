import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { Effect, Exit, Layer } from 'effect';
import {
    PALMPAY_T_PLUS_N_DAYS,
    lagosRailPullWindow,
} from '@/fx/treasury-recon/rail-statement/dates';
import {
    PALMPAY_RAIL,
    STATEMENT_SOURCE,
    hashProviderPayload,
    normalizePalmPayStatementRow,
} from '@/fx/treasury-recon/rail-statement/normalize';
import { PalmPayRailStatementIngestService } from '@/fx/treasury-recon/rail-statement/PalmPayRailStatementIngestService';
import {
    PALMPAY_CSV_MAX_ROWS,
    PalmPayStatementError,
    parsePalmPayCsv,
} from '@/fx/treasury-recon/rail-statement/parsePalmPayCsv';
import {
    IRailStatementStore,
    PersistRailStatementInput,
    PersistRailStatementResult,
    RailStatementStore,
} from '@/fx/treasury-recon/rail-statement/store';

const fixture = (name: string): string =>
    readFileSync(join(__dirname, 'fixtures', name), 'utf8');

describe('PalmPay CSV parser', () => {
    it('maps Title Case merchant-export headers and quoted payee names', () => {
        const parsed = parsePalmPayCsv(fixture('palmpay-example-merchant-export.csv'));

        expect(parsed.headers).toContain('Order ID');
        expect(parsed.rows).toHaveLength(2);
        expect(parsed.rows[0]['Payee Name']).toBe('Doe, Jane');
        expect(parsed.recognizedFields).toEqual(
            expect.arrayContaining(['orderId', 'orderNo', 'sessionId', 'amount', 'status'])
        );
    });

    it('accepts API-style camelCase headers from the payout schema', () => {
        const parsed = parsePalmPayCsv(fixture('palmpay-example-api-headers.csv'));
        expect(parsed.rows).toHaveLength(1);
        expect(parsed.rows[0].orderId).toBe('stg_idem-3');
        expect(parsed.rows[0].orderNo).toBe('PP20260916011');
    });

    it('rejects a CSV with no identity column', () => {
        expect(() => parsePalmPayCsv('Amount,Status\n25000,Success\n')).toThrow(
            PalmPayStatementError
        );
        try {
            parsePalmPayCsv('Amount,Status\n25000,Success\n');
        } catch (error) {
            expect(error).toBeInstanceOf(PalmPayStatementError);
            expect((error as PalmPayStatementError).code).toBe('CSV_HEADERS_UNRECOGNIZED');
        }
    });

    it('rejects an empty CSV', () => {
        expect(() => parsePalmPayCsv('   ')).toThrow(/CSV text is empty/);
    });

    it('rejects a file over the row cap', () => {
        const header = 'orderId,amount';
        const rows = Array.from({ length: PALMPAY_CSV_MAX_ROWS + 1 }, (_, i) => `id-${i},1`);
        expect(() => parsePalmPayCsv([header, ...rows].join('\n'))).toThrow(/exceeds/);
    });
});

describe('PalmPay rail row normalization', () => {
    it('maps merchant-export columns onto SafeHaven/HC match keys', () => {
        const parsed = parsePalmPayCsv(fixture('palmpay-example-merchant-export.csv'));
        const row = normalizePalmPayStatementRow(parsed.rows[0]);

        expect(row.rail).toBe(PALMPAY_RAIL);
        expect(row.source).toBe(STATEMENT_SOURCE);
        expect(row.providerRowId).toBe('PP20260917001');
        expect(row.sessionId).toBe('PP20260917001');
        expect(row.paymentReference).toBe('idem-key-1');
        expect(row.amountNative).toBe(25000);
        expect(row.currency).toBe('NGN');
        expect(row.feesNative).toBe(10.5);
        expect(row.status).toBe('Success');
        expect(row.creditAccountNumber).toBe('0123456789');
        expect(row.creditAccountName).toBe('Doe, Jane');
        expect(row.destinationInstitutionCode).toBe('058');
        expect(row.narration).toBe('Payout to Jane');
        expect(row.transferType).toBe('Outwards');
        expect(row.providerOccurredAt).toBe('2026-09-17T09:16:22.000Z');
        expect(row.rawPayload['Order No']).toBe('PP20260917001');
        expect(row.payloadHash).toBe(hashProviderPayload(row.rawPayload));
    });

    it('maps numeric orderStatus 2 to success and falls back sessionId to orderNo', () => {
        const parsed = parsePalmPayCsv(fixture('palmpay-example-merchant-export.csv'));
        const row = normalizePalmPayStatementRow(parsed.rows[1]);

        expect(row.status).toBe('success');
        expect(row.sessionId).toBe('PP20260917002');
        expect(row.paymentReference).toBe('idem-key-2');
        expect(row.amountNative).toBe(7000);
    });

    it('reads API field names and epoch timestamps', () => {
        const parsed = parsePalmPayCsv(fixture('palmpay-example-api-headers.csv'));
        const row = normalizePalmPayStatementRow(parsed.rows[0]);

        expect(row.providerRowId).toBe('PP20260916011');
        expect(row.sessionId).toBe('PP20260916011');
        expect(row.paymentReference).toBe('stg_idem-3');
        expect(row.status).toBe('success');
        expect(row.providerOccurredAt).toBe(new Date(1726560960000).toISOString());
        expect(row.creditAccountNumber).toBe('2222222222');
    });

    it('keeps explicit UTC timestamps instead of reinterpreting them as Lagos', () => {
        const row = normalizePalmPayStatementRow({
            orderNo: 'PP-UTC',
            completedTime: '2026-09-17T10:16:22.000Z',
            amount: '1',
        });
        expect(row.providerOccurredAt).toBe('2026-09-17T10:16:22.000Z');
    });

    it('converts kobo amounts and stores blank merchant refs as null', () => {
        const parsed = parsePalmPayCsv(fixture('palmpay-example-kobo-and-blank-ref.csv'));
        const row = normalizePalmPayStatementRow(parsed.rows[0]);

        expect(row.paymentReference).toBeNull();
        expect(row.providerRowId).toBe('PP20260916099');
        expect(row.sessionId).toBe('PP20260916099');
        expect(row.amountNative).toBe(12500);
        expect(row.feesNative).toBe(5);
        expect(row.status).toBe('Successful');
        expect(row.providerOccurredAt).toBe('2026-09-17T08:15:00.000Z');
        expect(row.creditAccountNumber).toBe('5555555555');
        expect(row.creditAccountName).toBe('Blank Ref');
    });
});

describe('PalmPayRailStatementIngestService', () => {
    const createMemoryStore = () => {
        const pulls: PersistRailStatementInput[] = [];
        const store: IRailStatementStore = {
            persistPull: (input) =>
                Effect.sync(() => {
                    pulls.push(input);
                    const result: PersistRailStatementResult = {
                        batch: {
                            id: `batch_${pulls.length}`,
                            rail: input.rail,
                            source: input.source,
                            accountId: input.accountId,
                            reconDate: input.reconDate,
                            fromDate: input.fromDate,
                            toDate: input.toDate,
                            lookbackDays: input.lookbackDays,
                            transferType: input.transferType,
                            statusFilter: input.statusFilter,
                            pulledAt: new Date().toISOString(),
                            pageCount: input.rawPages.length,
                            rowCount: input.rows.length,
                            rawPages: input.rawPages,
                            payloadHash: 'hash',
                            retainUntil: new Date().toISOString(),
                        },
                        upsertedRowCount: input.rows.length,
                    };
                    return result;
                }),
        };
        return { store, pulls };
    };

    const runIngest = (
        store: IRailStatementStore,
        request: Parameters<PalmPayRailStatementIngestService['ingestForLagosDay']>[0]
    ) => {
        const layer = PalmPayRailStatementIngestService.Default.pipe(
            Layer.provide(Layer.succeed(RailStatementStore, store))
        );
        return Effect.runPromise(
            Effect.gen(function* () {
                const service = yield* PalmPayRailStatementIngestService;
                return yield* service.ingestForLagosDay(request);
            }).pipe(Effect.provide(layer))
        );
    };

    it('uses the Lagos recon day plus T+1 lookback', () => {
        expect(lagosRailPullWindow('2026-09-17', PALMPAY_T_PLUS_N_DAYS)).toEqual({
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
        });
    });

    it('persists raw CSV pages and normalized palmpay statement rows', async () => {
        const { store, pulls } = createMemoryStore();
        const csvText = fixture('palmpay-example-merchant-export.csv');
        const result = await runIngest(store, {
            reconDate: '2026-09-17',
            csvText,
        });

        expect(result.reconDate).toBe('2026-09-17');
        expect(result.fromDate).toBe('2026-09-16');
        expect(result.toDate).toBe('2026-09-17');
        expect(result.lookbackDays).toBe(1);
        expect(result.statement.upsertedRowCount).toBe(2);
        expect(result.statement.batch.rail).toBe(PALMPAY_RAIL);
        expect(pulls).toHaveLength(1);
        expect(pulls[0].rail).toBe(PALMPAY_RAIL);
        expect(pulls[0].source).toBe(STATEMENT_SOURCE);
        expect(pulls[0].transferType).toBe('Outwards');
        expect(pulls[0].rows.map((row) => row.providerRowId)).toEqual([
            'PP20260917001',
            'PP20260917002',
        ]);
        expect(pulls[0].rows.map((row) => row.paymentReference)).toEqual([
            'idem-key-1',
            'idem-key-2',
        ]);
        expect(pulls[0].rawPages).toEqual([
            {
                kind: 'csv',
                headers: parsePalmPayCsv(csvText).headers,
                rows: parsePalmPayCsv(csvText).rows,
            },
        ]);
    });

    it('fails closed on an invalid recon date before persisting', async () => {
        const { store, pulls } = createMemoryStore();
        const exit = await Effect.runPromiseExit(
            Effect.gen(function* () {
                const service = yield* PalmPayRailStatementIngestService;
                return yield* service.ingestForLagosDay({
                    reconDate: 'not-a-date',
                    csvText: fixture('palmpay-example-merchant-export.csv'),
                });
            }).pipe(
                Effect.provide(
                    PalmPayRailStatementIngestService.Default.pipe(
                        Layer.provide(Layer.succeed(RailStatementStore, store))
                    )
                )
            )
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(pulls).toHaveLength(0);
    });

    it('does not call any PalmPay HTTP client — CSV only', () => {
        const source = readFileSync(
            require.resolve('@/fx/treasury-recon/rail-statement/PalmPayRailStatementIngestService'),
            'utf8'
        );
        expect(source).not.toMatch(/listAll|queryPayStatus|getMerchantBalance|baseApiUrl/);
    });
});
