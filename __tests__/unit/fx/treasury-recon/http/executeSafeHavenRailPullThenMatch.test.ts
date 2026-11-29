const mockExecutePull = jest.fn();
const mockRunMatch = jest.fn();
const mockLoggerInfo = jest.fn();
const mockLoggerError = jest.fn();

jest.mock('@/fx/treasury-recon/http/executeSafeHavenRailPull', () => ({
    executeSafeHavenRailStatementPull: (...args: unknown[]) => mockExecutePull(...args),
}));

jest.mock('@/fx/treasury-recon/rail-statement/matcher/job', () => ({
    runRailStatementMatchJobPromise: (...args: unknown[]) => mockRunMatch(...args),
}));

jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: {
        info: (...args: unknown[]) => mockLoggerInfo(...args),
        warn: jest.fn(),
        error: (...args: unknown[]) => mockLoggerError(...args),
        debug: jest.fn(),
    },
}));

import {
    executeSafeHavenRailStatementPullThenMatch,
    toSafeHavenRailMatchAfterPull,
} from '@/fx/treasury-recon/http/executeSafeHavenRailPullThenMatch';
import type { RailMatchJobSummary } from '@/fx/treasury-recon/rail-statement/matcher/job';

const pullResult = {
    reconDate: '2026-09-17',
    fromDate: '2026-09-16',
    toDate: '2026-09-17',
    lookbackDays: 1,
    transfers: {
        batch: {
            id: 'batch_transfers',
            rail: 'safehaven',
            source: 'transfers',
            accountId: 'acc_default',
            reconDate: '2026-09-17',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
            transferType: 'Outwards',
            statusFilter: null,
            pulledAt: '2026-09-17T10:00:00.000Z',
            pageCount: 1,
            rowCount: 2,
            rawPages: [],
            payloadHash: 'hash',
            retainUntil: '2028-09-17T10:00:00.000Z',
        },
        upsertedRowCount: 2,
    },
    statement: null,
    statementError: null,
    payoutInwards: null,
    payoutInwardsError: null,
    collection: {
        skipped: true,
        skipReason: 'collection_account_id_unset',
        accountRole: 'collection' as const,
        accountNumberLast4: '6023',
        inwards: null,
        inwardsError: null,
        statement: null,
        statementError: null,
    },
};

const matchSummary = (): RailMatchJobSummary => ({
    reconDate: '2026-09-17',
    persisted: 2,
    matcher: 'RailStatementMatchService',
    job: 'RailStatementMatchJob',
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
            matchKey: 'unmatched_provider:safehaven:tr_2',
            amountNative: '1',
            asset: 'NGN',
            linkedEventIds: [],
            description: 'Partner paid; Azza silent',
            metadata: {},
        },
    ],
    unmatchedAzza: [],
    deferred: { providerRowIds: [], azzaTransactionIds: [] },
    exceptionCandidates: [
        {
            type: 'unmatched_provider_payout',
            reconDate: '2026-09-17',
            rail: 'safehaven',
            venueId: 'safehaven',
            matchKey: 'unmatched_provider:safehaven:tr_2',
            amountNative: '1',
            asset: 'NGN',
            linkedEventIds: [],
            description: 'Partner paid; Azza silent',
            metadata: {},
        },
    ],
});

describe('executeSafeHavenRailStatementPullThenMatch', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockExecutePull.mockResolvedValue(pullResult);
        mockRunMatch.mockResolvedValue(matchSummary());
    });

    it('invokes match with the same reconDate after a successful pull', async () => {
        const result = await executeSafeHavenRailStatementPullThenMatch({
            reconDate: '2026-09-17',
        });

        expect(mockExecutePull).toHaveBeenCalledWith({ reconDate: '2026-09-17' });
        expect(mockRunMatch).toHaveBeenCalledWith({
            reconDate: '2026-09-17',
            rail: 'safehaven',
            lookbackDays: 1,
        });
        expect(result.reconDate).toBe('2026-09-17');
        expect(result.match).toEqual({
            status: 'complete',
            reconDate: '2026-09-17',
            rail: 'safehaven',
            persisted: 2,
            hardMatchCount: 0,
            softProposalCount: 1,
            unmatchedProviderCount: 1,
            unmatchedAzzaCount: 0,
            dualRailCount: 0,
            exceptionCandidateCount: 1,
            softAutoClosed: false,
            softAutoExplained: false,
        });
    });

    it('uses the pull result reconDate when the request omitted one', async () => {
        await executeSafeHavenRailStatementPullThenMatch({});

        expect(mockExecutePull).toHaveBeenCalledWith({});
        expect(mockRunMatch).toHaveBeenCalledWith({
            reconDate: '2026-09-17',
            rail: 'safehaven',
            lookbackDays: 1,
        });
    });

    it('does not invoke match when the pull fails', async () => {
        mockExecutePull.mockRejectedValue(new Error('SAFEHAVEN_PULL_FAILED'));

        await expect(
            executeSafeHavenRailStatementPullThenMatch({ reconDate: '2026-09-17' })
        ).rejects.toThrow('SAFEHAVEN_PULL_FAILED');

        expect(mockRunMatch).not.toHaveBeenCalled();
    });

    it('does not fail the pull when match throws, and never auto-explains soft rows', async () => {
        mockRunMatch.mockRejectedValue(new Error('db write failed'));

        const result = await executeSafeHavenRailStatementPullThenMatch({
            reconDate: '2026-09-17',
        });

        expect(result.transfers.batch.id).toBe('batch_transfers');
        expect(result.match).toEqual({
            status: 'failed',
            reconDate: '2026-09-17',
            rail: 'safehaven',
            persisted: 0,
            hardMatchCount: 0,
            softProposalCount: 0,
            unmatchedProviderCount: 0,
            unmatchedAzzaCount: 0,
            dualRailCount: 0,
            exceptionCandidateCount: 0,
            softAutoClosed: false,
            softAutoExplained: false,
        });
        expect(mockLoggerError).toHaveBeenCalledWith(
            'safehaven-rail-statement-after-pull-match: failed',
            expect.objectContaining({
                rail: 'safehaven',
                reconDate: '2026-09-17',
                errorCode: 'MATCH_FAILED',
            })
        );
    });

    it('never marks soft proposals auto-explained on the after-pull summary', () => {
        const summary = matchSummary();
        const match = toSafeHavenRailMatchAfterPull(summary);

        expect(summary.softProposals[0]?.autoClosed).toBe(false);
        expect(match.softAutoClosed).toBe(false);
        expect(match.softAutoExplained).toBe(false);
        expect(JSON.stringify(match)).not.toContain('explained');
    });
});
