import { describe, expect, it, jest } from '@jest/globals';
import { Effect, Exit, Layer } from 'effect';
import {
    SafeHavenConfig,
    SafeHavenError,
    SafeHavenPayoutService,
} from '@/fx/safehaven/SafeHavenPayoutService';
import type { SafeHavenCollectedPages, SafeHavenTransferListItem } from '@/fx/safehaven/types';
import {
    SAFEHAVEN_T_PLUS_N_DAYS,
    assertLagosDate,
    lagosRailPullWindow,
    retainUntilFrom,
    previousLagosDate,
    todayLagosDate,
} from '@/fx/treasury-recon/rail-statement/dates';
import {
    hashProviderPayload,
    normalizeSafeHavenStatement,
    normalizeSafeHavenTransfer,
} from '@/fx/treasury-recon/rail-statement/normalize';
import { SafeHavenRailStatementPullService } from '@/fx/treasury-recon/rail-statement/SafeHavenRailStatementPullService';
import {
    IRailStatementStore,
    PersistRailStatementInput,
    PersistRailStatementResult,
    RailStatementStore,
} from '@/fx/treasury-recon/rail-statement/store';

describe('Lagos rail pull window', () => {
    it('uses the recon Lagos day plus T+1 lookback', () => {
        expect(lagosRailPullWindow('2026-09-17')).toEqual({
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: SAFEHAVEN_T_PLUS_N_DAYS,
        });
    });

    it('rejects a non-calendar date', () => {
        expect(() => assertLagosDate('17/09/2026')).toThrow(/Invalid Lagos calendar date/);
    });

    it('formats today in Africa/Lagos', () => {
        expect(todayLagosDate(new Date('2026-09-17T23:30:00+01:00'))).toBe('2026-09-17');
        expect(todayLagosDate(new Date('2026-09-17T23:30:00Z'))).toBe('2026-09-18');
    });

    it('uses the previous Lagos calendar day after midnight WAT', () => {
        expect(previousLagosDate(new Date('2026-09-17T23:30:00+01:00'))).toBe('2026-09-16');
        expect(previousLagosDate(new Date('2026-09-18T00:15:00+01:00'))).toBe('2026-09-17');
        expect(previousLagosDate(new Date('2026-09-17T23:30:00Z'))).toBe('2026-09-17');
    });

    it('retains batches for at least 24 months', () => {
        const pulledAt = new Date('2026-09-17T10:00:00Z');
        expect(retainUntilFrom(pulledAt).toISOString()).toBe('2028-09-17T10:00:00.000Z');
    });
});

describe('SafeHaven rail row normalization', () => {
    it('tags inwards counterparty name/account for provider-ledger credits', () => {
        const row = normalizeSafeHavenTransfer(
            {
                _id: 'tr_in_1',
                type: 'Inwards',
                sessionId: 'sess_in',
                paymentReference: 'pay_in',
                status: 'Completed',
                amount: 150000,
                debitAccountNumber: '9000000003',
                debitAccountName: 'Example Payer Ltd',
                creditAccountNumber: '9000000001',
                creditAccountName: 'USEAZZA',
                narration: 'Stabyl sell',
                createdAt: '2026-09-17T09:15:00.000Z',
            },
            { role: 'payout_main', accountId: 'acc_payout', accountNumberLast4: '6117' }
        );

        expect(row.transferType).toBe('Inwards');
        expect(row.debitAccountNumber).toBe('9000000003');
        expect(row.creditAccountNumber).toBe('9000000001');
        expect(row.creditAccountName).toBe('Example Payer Ltd');
        expect(row.rawPayload.azzaAccount).toEqual({
            role: 'payout_main',
            accountId: 'acc_payout',
            accountNumberLast4: '6117',
        });
    });

    it('maps transfer sessionId and paymentReference for later match keys', () => {
        const row = normalizeSafeHavenTransfer({
            _id: 'tr_1',
            type: 'Outwards',
            sessionId: '999240session',
            paymentReference: 'idem-key-1',
            status: 'Completed',
            isReversed: false,
            amount: 25000,
            fees: 10,
            debitAccountNumber: '9000000001',
            creditAccountNumber: '0123456789',
            creditAccountName: 'Jane Doe',
            destinationInstitutionCode: '058',
            narration: 'Payout',
            createdAt: '2026-09-17T09:15:00.000Z',
            account: { currencyCode: 'NGN', accountNumber: '9000000001' },
        });

        expect(row.source).toBe('transfers');
        expect(row.providerRowId).toBe('tr_1');
        expect(row.sessionId).toBe('999240session');
        expect(row.paymentReference).toBe('idem-key-1');
        expect(row.amountNative).toBe(25000);
        expect(row.currency).toBe('NGN');
        expect(row.rawPayload._id).toBe('tr_1');
        expect(row.payloadHash).toBe(hashProviderPayload(row.rawPayload));
    });

    it('stores empty paymentReference as null so later match does not key on blank strings', () => {
        const row = normalizeSafeHavenTransfer({
            _id: 'tr_2',
            amount: 1,
            paymentReference: '   ',
            sessionId: 'sess',
        });
        expect(row.paymentReference).toBeNull();
    });

    it('normalizes statement Debit/Credit rows without inventing a sessionId', () => {
        const row = normalizeSafeHavenStatement({
            _id: 'st_1',
            type: 'Debit',
            paymentReference: '999240session',
            amount: 10000,
            isReversal: false,
            transactionDate: '2026-09-17T09:15:00.000Z',
            account: { accountNumber: '9000000001', accountName: 'AZZA', currencyCode: 'NGN' },
        });

        expect(row.source).toBe('statement');
        expect(row.sessionId).toBeNull();
        expect(row.paymentReference).toBe('999240session');
        expect(row.debitAccountNumber).toBe('9000000001');
        expect(row.creditAccountNumber).toBeNull();
        expect(row.providerOccurredAt).toBe('2026-09-17T09:15:00.000Z');
    });
});

describe('SafeHavenRailStatementPullService', () => {
    const config: {
        baseUrl: string;
        clientId: string;
        clientAssertion: string;
        accountNumber: string;
        accountId: string;
        collectionAccountNumber: string;
        collectionAccountId?: string;
    } = {
        baseUrl: 'https://safehaven.test',
        clientId: 'client',
        clientAssertion: 'assertion',
        accountNumber: '9000000001',
        accountId: 'acc_default',
        collectionAccountNumber: '9000000002',
    };

    const transferPage: SafeHavenCollectedPages<SafeHavenTransferListItem> = {
        items: [
            {
                _id: 'tr_1',
                amount: 5000,
                type: 'Outwards',
                sessionId: 'sess_1',
                paymentReference: 'idem-1',
            },
            {
                _id: 'tr_2',
                amount: 7000,
                type: 'Outwards',
                sessionId: 'sess_2',
                paymentReference: '',
            },
        ],
        pages: [
            {
                items: [],
                pagination: { total: 2, pages: 1, page: 0, limit: 100 },
                raw: { statusCode: 200, data: [{ _id: 'tr_1' }, { _id: 'tr_2' }] },
            },
        ],
    };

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

    const inwardsPage: SafeHavenCollectedPages<SafeHavenTransferListItem> = {
        items: [
            {
                _id: 'tr_in_1',
                amount: 150000,
                type: 'Inwards',
                sessionId: 'sess_in',
                paymentReference: 'stabyl-1',
                debitAccountNumber: '9000000003',
                debitAccountName: 'Example Payer Ltd',
                creditAccountNumber: '9000000001',
            },
        ],
        pages: [
            {
                items: [],
                pagination: { total: 1, pages: 1, page: 0, limit: 100 },
                raw: { statusCode: 200, data: [{ _id: 'tr_in_1' }] },
            },
        ],
    };

    const collectionStatementPage = {
        items: [
            {
                _id: 'st_col_1',
                amount: 8000,
                type: 'Credit' as const,
                paymentReference: 'vba-ref-1',
                account: {
                    accountNumber: '9000000002',
                    accountName: 'USEAZZA',
                    currencyCode: 'NGN',
                },
            },
        ],
        pages: [
            {
                items: [],
                pagination: { total: 1, pages: 1, page: 0, limit: 100 },
                raw: { statusCode: 200, data: [{ _id: 'st_col_1' }] },
            },
        ],
    };

    const stubSafeHaven = (overrides: Partial<SafeHavenPayoutService> = {}) =>
        ({
            listAllTransfers: (
                params: {
                    accountId?: string;
                    type?: string;
                    fromDate?: string;
                    toDate?: string;
                } = {}
            ) => Effect.succeed(params.type === 'Inwards' ? inwardsPage : transferPage),
            listAllAccountStatements: () =>
                Effect.succeed({
                    items: [
                        {
                            _id: 'st_1',
                            amount: 5000,
                            type: 'Debit',
                            paymentReference: 'sess_1',
                        },
                    ],
                    pages: [
                        {
                            items: [],
                            pagination: { total: 1, pages: 1, page: 0, limit: 100 },
                            raw: { statusCode: 200, data: [{ _id: 'st_1' }] },
                        },
                    ],
                }),
            findAccountIdByNumber: () => Effect.succeed(null),
            ...overrides,
        }) as SafeHavenPayoutService;

    const runPull = (
        safeHaven: SafeHavenPayoutService,
        store: IRailStatementStore,
        request?: Parameters<SafeHavenRailStatementPullService['pullForLagosDay']>[0],
        configOverrides: Partial<typeof config> = {}
    ) => {
        const layer = SafeHavenRailStatementPullService.Default.pipe(
            Layer.provide(Layer.succeed(SafeHavenPayoutService, safeHaven)),
            Layer.provide(Layer.succeed(RailStatementStore, store)),
            Layer.provide(Layer.succeed(SafeHavenConfig, { ...config, ...configOverrides }))
        );
        return Effect.runPromise(
            Effect.gen(function* () {
                const service = yield* SafeHavenRailStatementPullService;
                return yield* service.pullForLagosDay(request);
            }).pipe(Effect.provide(layer))
        );
    };

    const transfersByType = (
        params: { accountId?: string; type?: string; fromDate?: string; toDate?: string } = {}
    ) => Effect.succeed(params.type === 'Inwards' ? inwardsPage : transferPage);

    it('pulls the Lagos day + T+1 window for Outwards transfers and persists raw + normalized rows', async () => {
        const { store, pulls } = createMemoryStore();
        const listAllTransfers = jest.fn(transfersByType);
        const result = await runPull(
            stubSafeHaven({ listAllTransfers } as Partial<SafeHavenPayoutService>),
            store,
            { reconDate: '2026-09-17' }
        );

        expect(listAllTransfers).toHaveBeenCalledWith({
            accountId: 'acc_default',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            type: 'Outwards',
        });
        expect(listAllTransfers).toHaveBeenCalledWith({
            accountId: 'acc_default',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            type: 'Inwards',
        });
        expect(result.transfers.upsertedRowCount).toBe(2);
        expect(result.statement?.upsertedRowCount).toBe(1);
        expect(result.payoutInwards?.upsertedRowCount).toBe(1);
        expect(result.collection.skipped).toBe(true);
        expect(pulls[0].rawPages).toEqual(transferPage.pages.map((page) => page.raw));
        expect(pulls[0].rows.map((row) => row.sessionId)).toEqual(['sess_1', 'sess_2']);
        expect(pulls[0].rows[1].paymentReference).toBeNull();
        const transferQuery = listAllTransfers.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(transferQuery).not.toHaveProperty('paymentReference');
        expect(transferQuery).not.toHaveProperty('sessionId');
    });

    it('still persists transfers when the optional statement endpoint fails', async () => {
        const { store, pulls } = createMemoryStore();
        const result = await runPull(
            stubSafeHaven({
                listAllAccountStatements: () =>
                    Effect.fail(new SafeHavenError('statement down', 'STATEMENT_FAILED')),
            }),
            store,
            { reconDate: '2026-09-17' }
        );

        expect(result.transfers.upsertedRowCount).toBe(2);
        expect(result.statement).toBeNull();
        expect(result.statementError).toBe('statement down');
        expect(pulls[0].source).toBe('transfers');
        expect(pulls[0].transferType).toBe('Outwards');
        expect(result.payoutInwards?.upsertedRowCount).toBe(1);
    });

    it('fails closed on an invalid recon date before calling the provider', async () => {
        const { store } = createMemoryStore();
        const listAllTransfers = jest.fn((..._args: unknown[]) => Effect.succeed(transferPage));
        const exit = await Effect.runPromiseExit(
            Effect.gen(function* () {
                const service = yield* SafeHavenRailStatementPullService;
                return yield* service.pullForLagosDay({ reconDate: 'not-a-date' });
            }).pipe(
                Effect.provide(
                    SafeHavenRailStatementPullService.Default.pipe(
                        Layer.provide(
                            Layer.succeed(
                                SafeHavenPayoutService,
                                stubSafeHaven({
                                    listAllTransfers,
                                } as Partial<SafeHavenPayoutService>)
                            )
                        ),
                        Layer.provide(Layer.succeed(RailStatementStore, store)),
                        Layer.provide(Layer.succeed(SafeHavenConfig, config))
                    )
                )
            )
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(listAllTransfers).not.toHaveBeenCalled();
    });

    it('ingests collection statement rows tagged to the collection account', async () => {
        const { store, pulls } = createMemoryStore();
        const listAllAccountStatements = jest.fn((params: { accountId?: string }) =>
            Effect.succeed(
                params.accountId === 'acc_collection'
                    ? collectionStatementPage
                    : {
                          items: [
                              {
                                  _id: 'st_1',
                                  amount: 5000,
                                  type: 'Debit',
                                  paymentReference: 'sess_1',
                              },
                          ],
                          pages: [
                              {
                                  items: [],
                                  pagination: { total: 1, pages: 1, page: 0, limit: 100 },
                                  raw: { statusCode: 200, data: [{ _id: 'st_1' }] },
                              },
                          ],
                      }
            )
        );
        const result = await runPull(
            stubSafeHaven({
                listAllAccountStatements,
            } as Partial<SafeHavenPayoutService>),
            store,
            { reconDate: '2026-09-17' },
            {
                collectionAccountId: 'acc_collection',
                collectionAccountNumber: '9000000002',
            }
        );

        expect(result.collection.skipped).toBe(false);
        expect(result.collection.accountNumberLast4).toBe('6023');
        expect(result.collection.statement?.upsertedRowCount).toBe(1);
        expect(result.transfers.upsertedRowCount).toBe(2);

        const collectionStatement = pulls.find(
            (pull) => pull.source === 'statement' && pull.accountId === 'acc_collection'
        );
        expect(collectionStatement?.rows[0]?.providerRowId).toBe('st_col_1');
        expect(collectionStatement?.rows[0]?.creditAccountNumber).toBe('9000000002');
        expect(collectionStatement?.rows[0]?.rawPayload.azzaAccount).toEqual({
            role: 'collection',
            accountId: 'acc_collection',
            accountNumberLast4: '6023',
        });
        expect(listAllAccountStatements).toHaveBeenCalledWith(
            expect.objectContaining({ accountId: 'acc_collection' })
        );
    });

    it('ingests inwards transfers for payout and collection accounts', async () => {
        const { store, pulls } = createMemoryStore();
        const listAllTransfers = jest.fn(
            (params: { accountId?: string; type?: string; fromDate?: string; toDate?: string }) => {
                if (params.type !== 'Inwards') return Effect.succeed(transferPage);
                if (params.accountId === 'acc_collection') {
                    return Effect.succeed({
                        items: [
                            {
                                _id: 'tr_col_in',
                                amount: 25000,
                                type: 'Inwards',
                                sessionId: 'sess_col_in',
                                debitAccountNumber: '9000000004',
                                debitAccountName: 'Example Counterparty',
                                creditAccountNumber: '9000000002',
                            },
                        ],
                        pages: [
                            {
                                items: [],
                                pagination: { total: 1, pages: 1, page: 0, limit: 100 },
                                raw: { statusCode: 200, data: [{ _id: 'tr_col_in' }] },
                            },
                        ],
                    });
                }
                return Effect.succeed(inwardsPage);
            }
        );

        const result = await runPull(
            stubSafeHaven({ listAllTransfers } as Partial<SafeHavenPayoutService>),
            store,
            { reconDate: '2026-09-17' },
            {
                collectionAccountId: 'acc_collection',
                collectionAccountNumber: '9000000002',
            }
        );

        expect(result.payoutInwards?.upsertedRowCount).toBe(1);
        expect(result.collection.inwards?.upsertedRowCount).toBe(1);
        expect(listAllTransfers).toHaveBeenCalledWith(
            expect.objectContaining({ accountId: 'acc_default', type: 'Inwards' })
        );
        expect(listAllTransfers).toHaveBeenCalledWith(
            expect.objectContaining({ accountId: 'acc_collection', type: 'Inwards' })
        );

        const payoutInwards = pulls.find(
            (pull) => pull.accountId === 'acc_default' && pull.transferType === 'Inwards'
        );
        const collectionInwards = pulls.find(
            (pull) => pull.accountId === 'acc_collection' && pull.transferType === 'Inwards'
        );
        expect(payoutInwards?.rows[0]?.creditAccountName).toBe('Example Payer Ltd');
        expect(payoutInwards?.rows[0]?.rawPayload.azzaAccount).toEqual({
            role: 'payout_main',
            accountId: 'acc_default',
            accountNumberLast4: '6117',
        });
        expect(collectionInwards?.rows[0]?.providerRowId).toBe('tr_col_in');
        expect(collectionInwards?.rows[0]?.debitAccountNumber).toBe('9000000004');
    });

    it('upserts the same provider row id on a second pull (idempotent)', async () => {
        const { store, pulls } = createMemoryStore();
        const safeHaven = stubSafeHaven();
        await runPull(safeHaven, store, { reconDate: '2026-09-17' });
        await runPull(safeHaven, store, { reconDate: '2026-09-17' });

        const outwardsPulls = pulls.filter(
            (pull) => pull.accountId === 'acc_default' && pull.transferType === 'Outwards'
        );
        expect(outwardsPulls).toHaveLength(2);
        expect(outwardsPulls[0]?.rows.map((row) => row.providerRowId)).toEqual(
            outwardsPulls[1]?.rows.map((row) => row.providerRowId)
        );
        expect(outwardsPulls[0]?.rows.map((row) => row.providerRowId)).toEqual(['tr_1', 'tr_2']);
    });

    it('skips collection ingest when collection accountId is unset and lookup returns nothing', async () => {
        const { store, pulls } = createMemoryStore();
        const findAccountIdByNumber = jest.fn((..._args: unknown[]) => Effect.succeed(null));
        const listAllAccountStatements = jest.fn((..._args: unknown[]) =>
            Effect.succeed({
                items: [],
                pages: [],
            })
        );
        const result = await runPull(
            stubSafeHaven({
                findAccountIdByNumber,
                listAllAccountStatements,
            } as Partial<SafeHavenPayoutService>),
            store,
            { reconDate: '2026-09-17' }
        );

        expect(result.collection).toEqual(
            expect.objectContaining({
                skipped: true,
                skipReason: 'collection_account_id_unset',
                accountNumberLast4: '6023',
                statement: null,
                inwards: null,
            })
        );
        expect(result.transfers.upsertedRowCount).toBe(2);
        expect(findAccountIdByNumber).toHaveBeenCalled();
        expect(pulls.some((pull) => pull.accountId && pull.accountId !== 'acc_default')).toBe(
            false
        );
        expect(listAllAccountStatements).toHaveBeenCalledTimes(1);
        expect(listAllAccountStatements).toHaveBeenCalledWith(
            expect.objectContaining({ accountId: 'acc_default' })
        );
    });
});
