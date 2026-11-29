import { describe, expect, it } from '@jest/globals';
import { RAIL_MATCH_JOB, RAIL_MATCH_OWNER, summarizeMatchResult } from '@/fx/treasury-recon/rail-statement/matcher/job';
import type { MatchRunResult } from '@/fx/treasury-recon/rail-statement/matcher/types';

describe('RailStatementMatchJob', () => {
    it('names the canonical matcher and does not auto-close soft proposals', () => {
        const result: MatchRunResult & { persisted: number } = {
            reconDate: '2026-09-17',
            persisted: 1,
            hardMatches: [],
            softProposals: [
                {
                    kind: 'soft',
                    keyUsed: 'amount_destination_time',
                    rail: 'safehaven',
                    providerRowId: 'tr_1',
                    providerId: 'p1',
                    azzaTransactionId: 'tx_1',
                    sessionId: null,
                    paymentReference: null,
                    idempotentKey: null,
                    amountNative: 1,
                    currency: 'NGN',
                    autoClosed: false,
                },
            ],
            dualRail: [],
            unmatchedProvider: [
                {
                    type: 'unmatched_provider_payout',
                    reconDate: '2026-09-17',
                    rail: 'safehaven',
                    venueId: 'safehaven',
                    matchKey: 'unmatched_provider:safehaven:tr_1',
                    amountNative: '1',
                    asset: 'NGN',
                    linkedEventIds: [],
                    description: 'Partner paid; Azza silent',
                    metadata: {},
                },
            ],
            unmatchedAzza: [],
            deferred: { providerRowIds: [], azzaTransactionIds: [] },
        };

        const summary = summarizeMatchResult(result);
        expect(summary.job).toBe(RAIL_MATCH_JOB);
        expect(summary.matcher).toBe(RAIL_MATCH_OWNER);
        expect(summary.softProposals[0]?.autoClosed).toBe(false);
        expect(summary.exceptionCandidates.map((item) => item.type)).toEqual([
            'unmatched_provider_payout',
        ]);
    });
});
