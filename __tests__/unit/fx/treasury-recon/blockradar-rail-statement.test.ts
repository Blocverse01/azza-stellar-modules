import { describe, expect, it, jest } from '@jest/globals';
import { Effect, Exit, Layer } from 'effect';
import {
    BlockradarError,
    BlockradarStatementService,
} from '@/fx/blockradar/BlockradarStatementService';
import type {
    BlockradarCollectedPages,
    BlockradarListedWallet,
    BlockradarScanTarget,
    BlockradarTransactionListItem,
} from '@/fx/blockradar/types';
import {
    BLOCKRADAR_T_PLUS_N_DAYS,
    lagosRailPullWindow,
} from '@/fx/treasury-recon/rail-statement/dates';
import {
    BLOCKRADAR_RAIL,
    TRANSACTIONS_SOURCE,
    hashProviderPayload,
    normalizeBlockradarTransaction,
} from '@/fx/treasury-recon/rail-statement/normalize';
import {
    BlockradarRailStatementPullService,
    BlockradarScanTargets,
} from '@/fx/treasury-recon/rail-statement/BlockradarRailStatementPullService';
import {
    IRailStatementStore,
    PersistRailStatementInput,
    PersistRailStatementResult,
    RailStatementStore,
} from '@/fx/treasury-recon/rail-statement/store';

const scanTargets: BlockradarScanTarget[] = [
    {
        chain: 'Base',
        walletId: 'wallet-base',
        addressId: null,
        role: 'master-wallet',
    },
    {
        chain: 'Base',
        walletId: 'wallet-base',
        addressId: 'onramp-addr',
        role: 'onramp-payout',
    },
    {
        chain: 'Base',
        walletId: 'wallet-base',
        addressId: 'offramp-addr',
        role: 'offramp-hot-wallet',
    },
];

describe('Blockradar rail row normalization', () => {
    it('maps reference and hash for later hard match keys', () => {
        const row = normalizeBlockradarTransaction(
            {
                id: 'br-tx-1',
                reference: 'offramp-debit-1',
                hash: '0xabcDEF',
                type: 'WITHDRAW',
                status: 'SUCCESS',
                amount: '12.5',
                gasFee: '0.01',
                senderAddress: '0xfrom',
                recipientAddress: '0xto',
                createdAt: '2026-09-17T09:15:00.000Z',
                asset: { symbol: 'USDC' },
            },
            { chain: 'Base', walletId: 'wallet-base', role: 'onramp-payout' }
        );

        expect(row.rail).toBe(BLOCKRADAR_RAIL);
        expect(row.source).toBe(TRANSACTIONS_SOURCE);
        expect(row.providerRowId).toBe('br-tx-1');
        expect(row.sessionId).toBe('0xabcDEF');
        expect(row.paymentReference).toBe('offramp-debit-1');
        expect(row.amountNative).toBe(12.5);
        expect(row.currency).toBe('USDC');
        expect(row.feesNative).toBe(0.01);
        expect(row.debitAccountNumber).toBe('0xfrom');
        expect(row.creditAccountNumber).toBe('0xto');
        expect(row.destinationInstitutionCode).toBe('Base');
        expect(row.providerOccurredAt).toBe('2026-09-17T09:15:00.000Z');
        expect(row.rawPayload.id).toBe('br-tx-1');
        expect(row.payloadHash).toBe(hashProviderPayload(row.rawPayload));
    });

    it('falls back sessionId to Blockradar id when hash is missing', () => {
        const row = normalizeBlockradarTransaction({
            id: 'br-tx-2',
            reference: 'azza-pay-1',
            amount: '1',
            status: 'FAILED',
        });
        expect(row.sessionId).toBe('br-tx-2');
        expect(row.paymentReference).toBe('azza-pay-1');
    });

    it('stores blank reference as null so later match does not key on blanks', () => {
        const row = normalizeBlockradarTransaction({
            id: 'br-tx-3',
            reference: '   ',
            hash: '0xhash',
            amount: '1',
        });
        expect(row.paymentReference).toBeNull();
        expect(row.sessionId).toBe('0xhash');
    });
});

describe('BlockradarRailStatementPullService', () => {
    const walletPage: BlockradarCollectedPages<BlockradarListedWallet> = {
        items: [{ id: 'wallet-base' }],
        pages: [{ items: [], pagination: { page: 1, pageSize: 50 }, raw: { data: [{ id: 'wallet-base' }] } }],
    };

    const txPage = (
        items: BlockradarTransactionListItem[]
    ): BlockradarCollectedPages<BlockradarTransactionListItem> => ({
        items,
        pages: [
            {
                items,
                pagination: { page: 1, pageSize: 50 },
                raw: { data: items },
            },
        ],
    });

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

    const stubBlockradar = (overrides: Partial<BlockradarStatementService> = {}) =>
        ({
            listAllWallets: () => Effect.succeed(walletPage),
            listAllWalletTransactions: () =>
                Effect.succeed(
                    txPage([
                        {
                            id: 'master-1',
                            reference: 'azza-pay-1',
                            hash: '0xmaster',
                            amount: '5',
                            createdAt: '2026-09-17T10:00:00.000Z',
                        },
                    ])
                ),
            listAllAddressTransactions: (_walletId: string, addressId: string) =>
                Effect.succeed(
                    txPage([
                        {
                            id: `${addressId}-tx`,
                            reference:
                                addressId === 'onramp-addr' ? 'azza-pay-2' : 'offramp-debit-1',
                            hash: `0x${addressId}`,
                            amount: '8',
                            createdAt: '2026-09-17T11:00:00.000Z',
                        },
                        {
                            id: `${addressId}-old`,
                            reference: 'old-ref',
                            hash: '0xold',
                            amount: '1',
                            createdAt: '2026-09-10T11:00:00.000Z',
                        },
                    ])
                ),
            ...overrides,
        }) as BlockradarStatementService;

    const runPull = (
        blockradar: BlockradarStatementService,
        store: IRailStatementStore,
        request?: Parameters<BlockradarRailStatementPullService['pullForLagosDay']>[0]
    ) => {
        const layer = BlockradarRailStatementPullService.Default.pipe(
            Layer.provide(Layer.succeed(BlockradarStatementService, blockradar)),
            Layer.provide(Layer.succeed(RailStatementStore, store)),
            Layer.provide(Layer.succeed(BlockradarScanTargets, scanTargets))
        );
        return Effect.runPromise(
            Effect.gen(function* () {
                const service = yield* BlockradarRailStatementPullService;
                return yield* service.pullForLagosDay(request);
            }).pipe(Effect.provide(layer))
        );
    };

    it('uses the Lagos recon day plus T+1 lookback', () => {
        expect(lagosRailPullWindow('2026-09-17', BLOCKRADAR_T_PLUS_N_DAYS)).toEqual({
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
        });
    });

    it('lists wallets then onramp/offramp/master txs and persists raw + normalized rows', async () => {
        const { store, pulls } = createMemoryStore();
        const listAllWallets = jest.fn((..._args: unknown[]) => Effect.succeed(walletPage));
        const listAllWalletTransactions = jest.fn((..._args: unknown[]) =>
            Effect.succeed(
                txPage([
                    {
                        id: 'master-1',
                        reference: 'azza-pay-1',
                        hash: '0xmaster',
                        amount: '5',
                        createdAt: '2026-09-17T10:00:00.000Z',
                    },
                ])
            )
        );
        const listAllAddressTransactions = jest.fn((walletId: string, addressId: string) =>
            Effect.succeed(
                txPage([
                    {
                        id: `${addressId}-tx`,
                        reference: addressId === 'onramp-addr' ? 'azza-pay-2' : 'offramp-debit-1',
                        hash: `0x${addressId}`,
                        amount: '8',
                        createdAt: '2026-09-17T11:00:00.000Z',
                    },
                ])
            )
        );

        const result = await runPull(
            stubBlockradar({
                listAllWallets,
                listAllWalletTransactions,
                listAllAddressTransactions,
            } as Partial<BlockradarStatementService>),
            store,
            { reconDate: '2026-09-17' }
        );

        expect(listAllWallets).toHaveBeenCalled();
        expect(listAllWalletTransactions).toHaveBeenCalledWith('wallet-base');
        expect(listAllAddressTransactions).toHaveBeenCalledWith('wallet-base', 'onramp-addr');
        expect(listAllAddressTransactions).toHaveBeenCalledWith('wallet-base', 'offramp-addr');
        expect(result.transactions.upsertedRowCount).toBe(3);
        expect(result.listedWalletCount).toBe(1);
        expect(result.scannedWallets.map((wallet) => wallet.role)).toEqual([
            'master-wallet',
            'onramp-payout',
            'offramp-hot-wallet',
        ]);
        expect(pulls[0].rail).toBe(BLOCKRADAR_RAIL);
        expect(pulls[0].source).toBe(TRANSACTIONS_SOURCE);
        expect(pulls[0].rows.map((row) => row.paymentReference).sort()).toEqual([
            'azza-pay-1',
            'azza-pay-2',
            'offramp-debit-1',
        ]);
        expect(pulls[0].rows.map((row) => row.sessionId).sort()).toEqual([
            '0xmaster',
            '0xofframp-addr',
            '0xonramp-addr',
        ]);
    });

    it('drops rows outside the Lagos recon window and dedupes by provider id', async () => {
        const { store, pulls } = createMemoryStore();
        const result = await runPull(stubBlockradar(), store, { reconDate: '2026-09-17' });

        expect(result.transactions.upsertedRowCount).toBe(3);
        expect(pulls[0].rows.some((row) => row.paymentReference === 'old-ref')).toBe(false);
        expect(new Set(pulls[0].rows.map((row) => row.providerRowId)).size).toBe(
            pulls[0].rows.length
        );
    });

    it('fails closed on an invalid recon date before calling the provider', async () => {
        const { store } = createMemoryStore();
        const listAllWallets = jest.fn((..._args: unknown[]) => Effect.succeed(walletPage));
        const exit = await Effect.runPromiseExit(
            Effect.gen(function* () {
                const service = yield* BlockradarRailStatementPullService;
                return yield* service.pullForLagosDay({ reconDate: 'not-a-date' });
            }).pipe(
                Effect.provide(
                    BlockradarRailStatementPullService.Default.pipe(
                        Layer.provide(
                            Layer.succeed(
                                BlockradarStatementService,
                                stubBlockradar({
                                    listAllWallets,
                                } as Partial<BlockradarStatementService>)
                            )
                        ),
                        Layer.provide(Layer.succeed(RailStatementStore, store)),
                        Layer.provide(Layer.succeed(BlockradarScanTargets, scanTargets))
                    )
                )
            )
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(listAllWallets).not.toHaveBeenCalled();
    });

    it('fails closed when the master key is rejected with 401', async () => {
        const { store, pulls } = createMemoryStore();
        const listAllWallets = jest.fn((..._args: unknown[]) =>
            Effect.fail(
                new BlockradarError({
                    message: 'Blockradar rejected the master wallet API key (HTTP 401). The key may be stale.',
                    code: 'AUTH_FAILED',
                    context: { statusCode: 401 },
                })
            )
        );

        const exit = await Effect.runPromiseExit(
            Effect.gen(function* () {
                const service = yield* BlockradarRailStatementPullService;
                return yield* service.pullForLagosDay({ reconDate: '2026-09-17' });
            }).pipe(
                Effect.provide(
                    BlockradarRailStatementPullService.Default.pipe(
                        Layer.provide(
                            Layer.succeed(
                                BlockradarStatementService,
                                stubBlockradar({
                                    listAllWallets,
                                } as Partial<BlockradarStatementService>)
                            )
                        ),
                        Layer.provide(Layer.succeed(RailStatementStore, store)),
                        Layer.provide(Layer.succeed(BlockradarScanTargets, scanTargets))
                    )
                )
            )
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(pulls).toHaveLength(0);
    });
});
