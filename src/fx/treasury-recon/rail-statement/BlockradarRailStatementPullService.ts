import { DatabaseError } from '@/fx/shared/errors';
import {
    BlockradarError,
    BlockradarStatementService,
} from '@/fx/blockradar/BlockradarStatementService';
import type {
    BlockradarCollectedPages,
    BlockradarScanTarget,
    BlockradarTransactionListItem,
} from '@/fx/blockradar/types';
import { Context, Effect } from 'effect';
import {
    assertLagosDate,
    BLOCKRADAR_T_PLUS_N_DAYS,
    lagosRailPullWindow,
    todayLagosDate,
} from './dates';
import {
    BLOCKRADAR_RAIL,
    TRANSACTIONS_SOURCE,
    normalizeBlockradarTransaction,
} from './normalize';
import { PersistRailStatementResult, RailStatementStore } from './store';
import { toLagosDate } from './matcher/keys';

export interface BlockradarRailPullRequest {
    reconDate?: string;
    lookbackDays?: number;
}

export interface BlockradarScannedWallet {
    chain: string;
    walletId: string;
    addressId: string | null;
    role: string;
    pageCount: number;
    rowCount: number;
}

export interface BlockradarRailPullResult {
    reconDate: string;
    fromDate: string;
    toDate: string;
    lookbackDays: number;
    listedWalletCount: number;
    scannedWallets: BlockradarScannedWallet[];
    transactions: PersistRailStatementResult;
}

export class BlockradarScanTargets extends Context.Tag('BlockradarScanTargets')<
    BlockradarScanTargets,
    readonly BlockradarScanTarget[]
>() {}

function transactionLagosDate(item: BlockradarTransactionListItem): string | null {
    const raw = item.createdAt ?? item.updatedAt;
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    const parsed = Date.parse(raw);
    if (Number.isNaN(parsed)) return null;
    return toLagosDate(new Date(parsed).toISOString());
}

function inLagosWindow(
    item: BlockradarTransactionListItem,
    fromDate: string,
    toDate: string
): boolean {
    const occurred = transactionLagosDate(item);
    if (!occurred) return true;
    return occurred >= fromDate && occurred <= toDate;
}

export class BlockradarRailStatementPullService extends Effect.Service<BlockradarRailStatementPullService>()(
    'fx/treasury-recon/BlockradarRailStatementPullService',
    {
        effect: Effect.gen(function* () {
            const blockradar = yield* BlockradarStatementService;
            const store = yield* RailStatementStore;
            const scanTargets = yield* BlockradarScanTargets;

            const pullForLagosDay = (
                request: BlockradarRailPullRequest = {}
            ): Effect.Effect<BlockradarRailPullResult, BlockradarError | DatabaseError> =>
                Effect.gen(function* () {
                    const reconDate = yield* Effect.try({
                        try: () => assertLagosDate(request.reconDate ?? todayLagosDate()),
                        catch: (error) =>
                            new BlockradarError({
                                message:
                                    error instanceof Error
                                        ? error.message
                                        : 'Invalid Lagos date',
                                code: 'INVALID_RECON_DATE',
                                context: error instanceof Error ? error.message : 'invalid_date',
                            }),
                    });
                    const window = lagosRailPullWindow(
                        reconDate,
                        request.lookbackDays ?? BLOCKRADAR_T_PLUS_N_DAYS
                    );

                    const listed = yield* blockradar.listAllWallets();
                    const listedWalletIds = new Set(
                        listed.items.map((wallet) => wallet.id).filter((id) => id.length > 0)
                    );

                    const rawPages: unknown[] = listed.pages.map((page) => page.raw);
                    const rowsByProviderId = new Map<
                        string,
                        ReturnType<typeof normalizeBlockradarTransaction>
                    >();
                    const scannedWallets: BlockradarScannedWallet[] = [];

                    for (const target of scanTargets) {
                        const collected: BlockradarCollectedPages<BlockradarTransactionListItem> =
                            target.addressId
                                ? yield* blockradar.listAllAddressTransactions(
                                      target.walletId,
                                      target.addressId
                                  )
                                : yield* blockradar.listAllWalletTransactions(target.walletId);

                        rawPages.push(...collected.pages.map((page) => page.raw));
                        const inWindow = collected.items.filter((item) =>
                            inLagosWindow(item, window.fromDate, window.toDate)
                        );
                        scannedWallets.push({
                            chain: target.chain,
                            walletId: target.walletId,
                            addressId: target.addressId,
                            role: target.role,
                            pageCount: collected.pages.length,
                            rowCount: inWindow.length,
                        });

                        for (const item of inWindow) {
                            const row = normalizeBlockradarTransaction(item, {
                                chain: target.chain,
                                walletId: target.walletId,
                                addressId: target.addressId,
                                role: target.role,
                            });
                            if (!rowsByProviderId.has(row.providerRowId)) {
                                rowsByProviderId.set(row.providerRowId, row);
                            }
                        }
                    }

                    const transactions = yield* store.persistPull({
                        rail: BLOCKRADAR_RAIL,
                        source: TRANSACTIONS_SOURCE,
                        accountId: null,
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        transferType: null,
                        statusFilter: null,
                        rawPages,
                        rows: Array.from(rowsByProviderId.values()),
                    });

                    yield* Effect.logInfo('Blockradar rail statement pull persisted', {
                        reconDate,
                        listedWalletCount: listedWalletIds.size,
                        scannedWalletCount: scannedWallets.length,
                        upsertedRowCount: transactions.upsertedRowCount,
                    });

                    return {
                        reconDate,
                        fromDate: window.fromDate,
                        toDate: window.toDate,
                        lookbackDays: window.lookbackDays,
                        listedWalletCount: listedWalletIds.size,
                        scannedWallets,
                        transactions,
                    };
                });

            return { pullForLagosDay };
        }),
        dependencies: [],
    }
) {}
