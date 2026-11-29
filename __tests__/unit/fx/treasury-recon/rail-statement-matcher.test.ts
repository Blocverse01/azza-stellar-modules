import { describe, expect, it } from '@jest/globals';
import { PATTERN_FLAG_EXCEPTIONS } from '@/fx/treasury-recon/constants';
import {
    FIAT_RAIL_T_PLUS_N,
    addLagosCalendarDays,
    isPastTPlusN,
} from '@/fx/treasury-recon/rail-statement/matcher/keys';
import { matchRailStatements } from '@/fx/treasury-recon/rail-statement/matcher/match';
import { selectDailyMoneyCheckProviderRows } from '@/fx/treasury-recon/rail-statement/matcher/payout-scope';
import { RAIL_ADAPTERS, isKnownRail } from '@/fx/treasury-recon/rail-statement/matcher/rails';
import type {
    AzzaPayoutRow,
    ProviderStatementRow,
} from '@/fx/treasury-recon/rail-statement/matcher/types';

function provider(
    partial: Partial<ProviderStatementRow> & Pick<ProviderStatementRow, 'id' | 'providerRowId'>
): ProviderStatementRow {
    return {
        rail: 'safehaven',
        source: 'transfers',
        sessionId: null,
        paymentReference: null,
        transferType: 'Outwards',
        status: 'Completed',
        isReversed: false,
        amountNative: 25000,
        currency: 'NGN',
        debitAccountNumber: '9000000001',
        creditAccountNumber: '0123456789',
        destinationInstitutionCode: '058',
        providerOccurredAt: '2026-09-16T10:00:00.000Z',
        ...partial,
    };
}

function azza(
    partial: Partial<AzzaPayoutRow> & Pick<AzzaPayoutRow, 'transactionId'>
): AzzaPayoutRow {
    return {
        idempotentKey: 'payout-1',
        status: 'complete',
        localAmount: 25000,
        localCurrencySymbol: 'NGN',
        usdAmount: 16.2,
        destinationAccountNumber: '0123456789',
        destinationBankCode: '058',
        createdAt: '2026-09-16T10:05:00.000Z',
        providerTransactionIds: ['sess-1'],
        ...partial,
    };
}

describe('SE-TR-RAIL-3 shared matcher', () => {
    it('registers future rails without waiting for their pulls', () => {
        expect(isKnownRail('palmpay')).toBe(true);
        expect(isKnownRail('honeycoin')).toBe(true);
        expect(isKnownRail('nuvion')).toBe(true);
        expect(isKnownRail('brails')).toBe(true);
        expect(isKnownRail('blockradar')).toBe(true);
        expect(RAIL_ADAPTERS.safehaven.tPlusNDays).toBe(FIAT_RAIL_T_PLUS_N);
        expect(RAIL_ADAPTERS.palmpay.tPlusNDays).toBe(1);
        expect(PATTERN_FLAG_EXCEPTIONS).toEqual(
            expect.arrayContaining([
                'unmatched_provider_payout',
                'unmatched_azza_payout',
                'dual_rail_success',
            ])
        );
    });

    it('hard-matches paymentReference to idempotentKey', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_1',
                    paymentReference: 'payout-1',
                    sessionId: 'sess-other',
                }),
            ],
            azzaPayouts: [azza({ transactionId: 'tx_1', idempotentKey: 'payout-1' })],
        });
        expect(result.hardMatches[0]?.keyUsed).toBe('payment_reference_idempotent_key');
        expect(result.hardMatches[0]?.autoClosed).toBe(false);
        expect(result.unmatchedProvider).toHaveLength(0);
        expect(result.unmatchedAzza).toHaveLength(0);
    });

    it('hard-matches sessionId to providerTransactionId', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_2',
                    sessionId: 'SH-SESSION-9',
                }),
            ],
            azzaPayouts: [
                azza({
                    transactionId: 'tx_2',
                    idempotentKey: 'other-key',
                    providerTransactionIds: ['sh-session-9'],
                }),
            ],
        });
        expect(result.hardMatches[0]?.keyUsed).toBe('session_id_provider_transaction_id');
        expect(result.hardMatches[0]?.azzaTransactionId).toBe('tx_2');
    });

    it('soft-matches amount + destination + time and never auto-closes', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_soft',
                    paymentReference: 'unknown-ref',
                    sessionId: 'unknown-sess',
                }),
            ],
            azzaPayouts: [
                azza({
                    transactionId: 'tx_soft',
                    idempotentKey: 'different-key',
                    providerTransactionIds: ['different-sess'],
                }),
            ],
        });
        expect(result.softProposals[0]?.autoClosed).toBe(false);
        expect(result.softProposals[0]?.keyUsed).toBe('amount_destination_time');
        expect(result.hardMatches).toHaveLength(0);
        expect(result.unmatchedProvider[0]?.metadata.softProposal).toEqual(
            expect.objectContaining({ azzaTransactionId: 'tx_soft', autoClosed: false })
        );
    });

    it('does not soft-propose when two Azza rows fit the same destination window', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [provider({ id: 'p1', providerRowId: 'tr_amb' })],
            azzaPayouts: [
                azza({ transactionId: 'tx_a', idempotentKey: 'a', providerTransactionIds: ['a'] }),
                azza({ transactionId: 'tx_b', idempotentKey: 'b', providerTransactionIds: ['b'] }),
            ],
        });
        expect(result.softProposals).toHaveLength(0);
    });

    it('promotes unmatched provider success past T+1 only', () => {
        const past = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_old',
                    paymentReference: 'nope',
                    sessionId: 'nope',
                    creditAccountNumber: '999',
                }),
            ],
            azzaPayouts: [],
        });
        expect(past.unmatchedProvider[0]?.type).toBe('unmatched_provider_payout');

        const sameDay = matchRailStatements({
            reconDate: '2026-09-16',
            providerRows: [
                provider({
                    id: 'p2',
                    providerRowId: 'tr_today',
                    paymentReference: 'nope',
                    sessionId: 'nope',
                    creditAccountNumber: '999',
                }),
            ],
            azzaPayouts: [],
        });
        expect(sameDay.unmatchedProvider).toHaveLength(0);
        expect(sameDay.deferred.providerRowIds).toContain('tr_today');
    });

    it('promotes unmatched Azza complete past T+1', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [],
            azzaPayouts: [azza({ transactionId: 'tx_silent', destinationAccountNumber: '000' })],
        });
        expect(result.unmatchedAzza[0]?.type).toBe('unmatched_azza_payout');
    });

    it('composes dual_rail_success at $0 residual', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_a',
                    paymentReference: 'same-key',
                    sessionId: 'sess-a',
                }),
                provider({
                    id: 'p2',
                    providerRowId: 'tr_b',
                    paymentReference: 'same-key',
                    sessionId: 'sess-b',
                }),
            ],
            azzaPayouts: [
                azza({
                    transactionId: 'tx_dual',
                    idempotentKey: 'same-key',
                    usdAmount: 0,
                    providerTransactionIds: ['sess-a', 'sess-b'],
                }),
            ],
        });
        expect(result.hardMatches.length).toBeGreaterThanOrEqual(2);
        expect(result.dualRail.some((item) => item.type === 'dual_rail_success')).toBe(true);
        expect(result.dualRail[0]?.metadata.firedAtZeroResidual).toBe(true);
    });

    it('coalesces statement rows already covered by a transfer session', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_1',
                    paymentReference: 'payout-1',
                    sessionId: 'sess-1',
                }),
                provider({
                    id: 'p2',
                    providerRowId: 'st_1',
                    source: 'statement',
                    paymentReference: 'payout-1',
                    sessionId: null,
                    status: 'Completed',
                }),
            ],
            azzaPayouts: [azza({ transactionId: 'tx_1', idempotentKey: 'payout-1' })],
        });
        expect(result.hardMatches).toHaveLength(1);
        expect(result.unmatchedProvider).toHaveLength(0);
    });

    it('skips reversed provider rows', () => {
        const result = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [
                provider({
                    id: 'p1',
                    providerRowId: 'tr_rev',
                    isReversed: true,
                    paymentReference: 'nope',
                    sessionId: 'nope',
                    creditAccountNumber: '1',
                }),
            ],
            azzaPayouts: [],
        });
        expect(result.unmatchedProvider).toHaveLength(0);
    });

    it('uses T+1 Lagos calendar days', () => {
        expect(addLagosCalendarDays('2026-09-16', 1)).toBe('2026-09-17');
        expect(isPastTPlusN('2026-09-16T23:00:00+01:00', '2026-09-17', 1)).toBe(true);
        expect(isPastTPlusN('2026-09-16T23:00:00+01:00', '2026-09-16', 1)).toBe(false);
    });

    it('keeps Daily money check scoped to payout outwards when collection/inwards rows are present', () => {
        const payoutOut = provider({
            id: 'p-out',
            providerRowId: 'tr_out',
            paymentReference: 'payout-1',
            sessionId: 'sess-1',
        });
        const payoutIn = provider({
            id: 'p-in',
            providerRowId: 'tr_in',
            transferType: 'Inwards',
            debitAccountNumber: '9000000003',
            creditAccountNumber: '9000000001',
            paymentReference: 'stabyl-1',
            sessionId: 'sess-in',
        });
        const collectionCredit = provider({
            id: 'p-col',
            providerRowId: 'st_col',
            source: 'statement',
            transferType: 'Credit',
            debitAccountNumber: null,
            creditAccountNumber: '9000000002',
            paymentReference: 'vba-ref',
            sessionId: null,
            status: 'Completed',
        });
        const payouts = [azza({ transactionId: 'tx_1', idempotentKey: 'payout-1' })];

        const unfiltered = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: [payoutOut, payoutIn, collectionCredit],
            azzaPayouts: payouts,
        });
        expect(
            unfiltered.unmatchedProvider.map((item) => String(item.metadata.providerRowId))
        ).toEqual(expect.arrayContaining(['tr_in', 'st_col']));

        const scopedRows = selectDailyMoneyCheckProviderRows([
            payoutOut,
            payoutIn,
            collectionCredit,
        ]);
        expect(scopedRows.map((row) => row.providerRowId)).toEqual(['tr_out']);

        const scoped = matchRailStatements({
            reconDate: '2026-09-17',
            providerRows: scopedRows,
            azzaPayouts: payouts,
        });
        expect(scoped.hardMatches).toHaveLength(1);
        expect(scoped.hardMatches[0]?.providerRowId).toBe('tr_out');
        expect(scoped.unmatchedProvider).toHaveLength(0);
        expect(scoped.unmatchedAzza).toHaveLength(0);
    });
});
