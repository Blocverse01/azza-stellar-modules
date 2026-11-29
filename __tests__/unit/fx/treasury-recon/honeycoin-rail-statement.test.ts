import { describe, expect, it, jest } from '@jest/globals';
import { Effect, Exit, Layer } from 'effect';
import {
    HoneyCoinConfig,
    HoneyCoinError,
    HoneyCoinPayoutService,
} from '@/fx/honeycoin/HoneyCoinPayoutService';
import type { HoneyCoinCollectedPages, HoneyCoinTransactionListItem } from '@/fx/honeycoin/types';
import {
    HONEYCOIN_T_PLUS_N_DAYS,
    lagosRailPullWindow,
} from '@/fx/treasury-recon/rail-statement/dates';
import {
    HONEYCOIN_RAIL,
    TRANSACTIONS_SOURCE,
    hashProviderPayload,
    normalizeHoneyCoinTransaction,
} from '@/fx/treasury-recon/rail-statement/normalize';
import { HoneyCoinRailStatementPullService } from '@/fx/treasury-recon/rail-statement/HoneyCoinRailStatementPullService';
import {
    IRailStatementStore,
    PersistRailStatementInput,
    PersistRailStatementResult,
    RailStatementStore,
} from '@/fx/treasury-recon/rail-statement/store';

describe('HoneyCoin rail row normalization', () => {
    it('maps transactionId and stripped externalReference for later hard match keys', () => {
        const row = normalizeHoneyCoinTransaction(
            {
                transactionId: 'onn4nQlnxWQbzZosaN57',
                externalReference: 'stg_idem-key-1',
                type: 'withdrew',
                status: 'SUCCESSFUL',
                amount: 2500,
                currency: 'KES',
                fullTimestamp: '2024-09-14T01:47:38+03:00',
                destination: 'Bank Account',
                beneficiary: {
                    accountName: 'John Doe',
                    accountNumber: '0712345678',
                    bankCode: 'MoMo',
                },
                fee: { feeAmount: 10, currency: 'KES' },
            },
            'stg_'
        );

        expect(row.rail).toBe(HONEYCOIN_RAIL);
        expect(row.source).toBe(TRANSACTIONS_SOURCE);
        expect(row.providerRowId).toBe('onn4nQlnxWQbzZosaN57');
        expect(row.sessionId).toBe('onn4nQlnxWQbzZosaN57');
        expect(row.paymentReference).toBe('idem-key-1');
        expect(row.amountNative).toBe(2500);
        expect(row.currency).toBe('KES');
        expect(row.feesNative).toBe(10);
        expect(row.creditAccountNumber).toBe('0712345678');
        expect(row.creditAccountName).toBe('John Doe');
        expect(row.destinationInstitutionCode).toBe('MoMo');
        expect(row.providerOccurredAt).toBe('2024-09-13T22:47:38.000Z');
        expect(row.rawPayload.transactionId).toBe('onn4nQlnxWQbzZosaN57');
        expect(row.payloadHash).toBe(hashProviderPayload(row.rawPayload));
    });

    it('stores blank or missing externalReference as null so later match does not key on blanks', () => {
        const blank = normalizeHoneyCoinTransaction({
            transactionId: 'tx_2',
            amount: 1,
            externalReference: '   ',
        });
        expect(blank.paymentReference).toBeNull();
        expect(blank.sessionId).toBe('tx_2');

        const missing = normalizeHoneyCoinTransaction({
            transactionId: 'tx_3',
            amount: 1,
        });
        expect(missing.paymentReference).toBeNull();
    });
});

describe('HoneyCoinRailStatementPullService', () => {
    const config = {
        baseUrl: 'https://api-v2.honeycoin.app',
        apiKey: 'api-key',
        publicKey: 'public-key',
        webhookSecret: 'webhook-secret',
        referencePrefix: 'stg_',
        b2bBaseUrl: 'https://api-v2.honeycoin.app',
    };

    const transactionPage: HoneyCoinCollectedPages<HoneyCoinTransactionListItem> = {
        items: [
            {
                transactionId: 'tx_1',
                amount: 2500,
                currency: 'KES',
                externalReference: 'stg_idem-1',
                status: 'SUCCESSFUL',
            },
            {
                transactionId: 'tx_2',
                amount: 7000,
                currency: 'GHS',
                externalReference: '',
                status: 'SUCCESSFUL',
            },
        ],
        pages: [
            {
                items: [],
                raw: {
                    success: true,
                    data: [{ transactionId: 'tx_1' }, { transactionId: 'tx_2' }],
                },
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

    const stubHoneyCoin = (overrides: Partial<HoneyCoinPayoutService> = {}) =>
        ({
            listAllTransactions: () => Effect.succeed(transactionPage),
            getTransaction: () =>
                Effect.fail(
                    new HoneyCoinError({
                        message: 'known-tx must not run on primary persist',
                        code: 'GET_TRANSACTION_FAILED',
                    })
                ),
            ...overrides,
        }) as HoneyCoinPayoutService;

    const runPull = (
        honeyCoin: HoneyCoinPayoutService,
        store: IRailStatementStore,
        request?: Parameters<HoneyCoinRailStatementPullService['pullForLagosDay']>[0]
    ) => {
        const layer = HoneyCoinRailStatementPullService.Default.pipe(
            Layer.provide(Layer.succeed(HoneyCoinPayoutService, honeyCoin)),
            Layer.provide(Layer.succeed(RailStatementStore, store)),
            Layer.provide(Layer.succeed(HoneyCoinConfig, config))
        );
        return Effect.runPromise(
            Effect.gen(function* () {
                const service = yield* HoneyCoinRailStatementPullService;
                return yield* service.pullForLagosDay(request);
            }).pipe(Effect.provide(layer))
        );
    };

    it('uses the Lagos recon day plus T+1 lookback', () => {
        expect(lagosRailPullWindow('2026-09-17', HONEYCOIN_T_PLUS_N_DAYS)).toEqual({
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
        });
    });

    it('pulls the full account list for the window and persists raw + normalized rows', async () => {
        const { store, pulls } = createMemoryStore();
        const listAllTransactions = jest.fn((..._args: unknown[]) =>
            Effect.succeed(transactionPage)
        );
        const getTransaction = jest.fn(() =>
            Effect.fail(
                new HoneyCoinError({
                    message: 'known-tx must not run on primary persist',
                    code: 'GET_TRANSACTION_FAILED',
                })
            )
        );
        const result = await runPull(
            stubHoneyCoin({
                listAllTransactions,
                getTransaction,
            } as Partial<HoneyCoinPayoutService>),
            store,
            { reconDate: '2026-09-17' }
        );

        expect(listAllTransactions).toHaveBeenCalledWith({
            startDate: '2026-09-16',
            endDate: '2026-09-17',
        });
        expect(getTransaction).not.toHaveBeenCalled();
        expect(result.transactions.upsertedRowCount).toBe(2);
        expect(result.transactions.batch.rail).toBe(HONEYCOIN_RAIL);
        expect(pulls[0].rail).toBe(HONEYCOIN_RAIL);
        expect(pulls[0].source).toBe(TRANSACTIONS_SOURCE);
        expect(pulls[0].rawPages).toEqual(transactionPage.pages.map((page) => page.raw));
        expect(pulls[0].rows.map((row) => row.sessionId)).toEqual(['tx_1', 'tx_2']);
        expect(pulls[0].rows[0].paymentReference).toBe('idem-1');
        expect(pulls[0].rows[1].paymentReference).toBeNull();
        const listQuery = listAllTransactions.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(listQuery).not.toHaveProperty('externalReference');
        expect(listQuery).not.toHaveProperty('status');
        expect(listQuery).not.toHaveProperty('currency');
    });

    it('fails closed on an invalid recon date before calling the provider', async () => {
        const { store } = createMemoryStore();
        const listAllTransactions = jest.fn((..._args: unknown[]) =>
            Effect.succeed(transactionPage)
        );
        const exit = await Effect.runPromiseExit(
            Effect.gen(function* () {
                const service = yield* HoneyCoinRailStatementPullService;
                return yield* service.pullForLagosDay({ reconDate: 'not-a-date' });
            }).pipe(
                Effect.provide(
                    HoneyCoinRailStatementPullService.Default.pipe(
                        Layer.provide(
                            Layer.succeed(
                                HoneyCoinPayoutService,
                                stubHoneyCoin({
                                    listAllTransactions,
                                } as Partial<HoneyCoinPayoutService>)
                            )
                        ),
                        Layer.provide(Layer.succeed(RailStatementStore, store)),
                        Layer.provide(Layer.succeed(HoneyCoinConfig, config))
                    )
                )
            )
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(listAllTransactions).not.toHaveBeenCalled();
    });
});
