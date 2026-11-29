const mockIsFeatureEnabled = jest.fn();
const mockExecutePull = jest.fn();
const mockLoggerInfo = jest.fn();
const mockLoggerError = jest.fn();

jest.mock('@/app/FeatureFlag/FeatureFlagService', () => ({
    __esModule: true,
    default: {
        isFeatureEnabled: (...args: unknown[]) => mockIsFeatureEnabled(...args),
    },
}));

jest.mock('@/fx/treasury-recon/http/executeSafeHavenRailPullThenMatch', () => ({
    executeSafeHavenRailStatementPullThenMatch: (...args: unknown[]) => mockExecutePull(...args),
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

import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import {
    runDailySafeHavenRailStatementPull,
    SAFEHAVEN_RAIL_DAILY_PULL_CRON,
    SAFEHAVEN_RAIL_DAILY_PULL_TZ,
} from '@/fx/treasury-recon/rail-statement/daily-pull-job';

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
            pulledAt: '2026-09-18T00:15:00.000Z',
            pageCount: 2,
            rowCount: 195,
            rawPages: [{ secret: 'do-not-log' }],
            payloadHash: 'hash',
            retainUntil: '2028-09-18T00:15:00.000Z',
        },
        upsertedRowCount: 195,
    },
    statement: {
        batch: {
            id: 'batch_statement',
            rail: 'safehaven',
            source: 'statement',
            accountId: 'acc_default',
            reconDate: '2026-09-17',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
            transferType: null,
            statusFilter: null,
            pulledAt: '2026-09-18T00:15:00.000Z',
            pageCount: 8,
            rowCount: 756,
            rawPages: [{ secret: 'do-not-log' }],
            payloadHash: 'hash',
            retainUntil: '2028-09-18T00:15:00.000Z',
        },
        upsertedRowCount: 756,
    },
    statementError: null,
    payoutInwards: {
        batch: {
            id: 'batch_payout_inwards',
            rail: 'safehaven',
            source: 'transfers',
            accountId: 'acc_default',
            reconDate: '2026-09-17',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            lookbackDays: 1,
            transferType: 'Inwards',
            statusFilter: null,
            pulledAt: '2026-09-18T00:15:00.000Z',
            pageCount: 1,
            rowCount: 4,
            rawPages: [{ secret: 'do-not-log' }],
            payloadHash: 'hash',
            retainUntil: '2028-09-18T00:15:00.000Z',
        },
        upsertedRowCount: 4,
    },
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
    match: {
        status: 'complete' as const,
        reconDate: '2026-09-17',
        rail: 'safehaven' as const,
        persisted: 2,
        hardMatchCount: 1,
        softProposalCount: 0,
        unmatchedProviderCount: 1,
        unmatchedAzzaCount: 0,
        dualRailCount: 0,
        exceptionCandidateCount: 1,
        softAutoClosed: false as const,
        softAutoExplained: false as const,
    },
};

describe('daily SafeHaven rail statement pull job', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockIsFeatureEnabled.mockResolvedValue(true);
        mockExecutePull.mockResolvedValue(pullResult);
    });

    it('is scheduled at 00:15 Africa/Lagos', () => {
        expect(SAFEHAVEN_RAIL_DAILY_PULL_CRON).toBe('15 0 * * *');
        expect(SAFEHAVEN_RAIL_DAILY_PULL_TZ).toBe('Africa/Lagos');
    });

    it('skips the provider pull when TREASURY_RECON_ENABLED is off', async () => {
        mockIsFeatureEnabled.mockResolvedValue(false);

        const outcome = await runDailySafeHavenRailStatementPull(
            new Date('2026-09-18T00:15:00+01:00')
        );

        expect(mockIsFeatureEnabled).toHaveBeenCalledWith(FeatureFlagKey.TREASURY_RECON_ENABLED);
        expect(mockExecutePull).not.toHaveBeenCalled();
        expect(outcome).toEqual({ skipped: true, reason: 'flag_disabled' });
        expect(mockLoggerInfo).toHaveBeenCalledWith(
            'safehaven-rail-statement-daily-pull: skipped',
            { reason: 'TREASURY_RECON_ENABLED_off' }
        );
    });

    it('pulls the previous Lagos day after midnight and logs counts only', async () => {
        const outcome = await runDailySafeHavenRailStatementPull(
            new Date('2026-09-18T00:15:00+01:00')
        );

        expect(mockExecutePull).toHaveBeenCalledWith({ reconDate: '2026-09-17' });
        expect(outcome).toEqual({
            skipped: false,
            reconDate: '2026-09-17',
            fromDate: '2026-09-16',
            toDate: '2026-09-17',
            status: 'complete',
            transferBatchId: 'batch_transfers',
            transferRowCount: 195,
            transferUpsertedRowCount: 195,
            statementBatchId: 'batch_statement',
            statementRowCount: 756,
            statementUpsertedRowCount: 756,
            statementFailed: false,
            payoutInwardsBatchId: 'batch_payout_inwards',
            payoutInwardsRowCount: 4,
            payoutInwardsFailed: false,
            collectionSkipped: true,
            collectionSkipReason: 'collection_account_id_unset',
            collectionAccountNumberLast4: '6023',
            collectionStatementBatchId: null,
            collectionInwardsBatchId: null,
            collectionFailed: false,
            match: pullResult.match,
        });

        const logged = JSON.stringify(mockLoggerInfo.mock.calls);
        expect(logged).not.toContain('do-not-log');
        expect(logged).not.toContain('rawPages');
        expect(mockLoggerInfo).toHaveBeenCalledWith(
            'safehaven-rail-statement-daily-pull: complete',
            expect.objectContaining({
                rail: 'safehaven',
                reconDate: '2026-09-17',
                transferRowCount: 195,
                statementRowCount: 756,
                statementFailed: false,
            })
        );
    });

    it('still uses yesterday Lagos when the tick is just after midnight UTC', async () => {
        await runDailySafeHavenRailStatementPull(new Date('2026-09-17T23:20:00Z'));

        expect(mockExecutePull).toHaveBeenCalledWith({ reconDate: '2026-09-17' });
    });

    it('records a partial outcome when statement soft-fails', async () => {
        mockExecutePull.mockResolvedValue({
            ...pullResult,
            statement: null,
            statementError: 'SafeHaven account statement failed',
        });

        const outcome = await runDailySafeHavenRailStatementPull(
            new Date('2026-09-18T00:15:00+01:00')
        );

        expect(outcome).toEqual(
            expect.objectContaining({
                skipped: false,
                status: 'partial',
                transferBatchId: 'batch_transfers',
                statementBatchId: null,
                statementFailed: true,
            })
        );

        const logged = JSON.stringify(mockLoggerInfo.mock.calls);
        expect(logged).not.toContain('SafeHaven account statement failed');
        expect(mockLoggerInfo).toHaveBeenCalledWith(
            'safehaven-rail-statement-daily-pull: complete',
            expect.objectContaining({ statementFailed: true })
        );
    });

    it('does not log provider error text when the pull throws', async () => {
        mockExecutePull.mockRejectedValue(new Error('token leaked: client-assertion-secret'));

        await expect(
            runDailySafeHavenRailStatementPull(new Date('2026-09-18T00:15:00+01:00'))
        ).rejects.toThrow('token leaked: client-assertion-secret');

        expect(mockLoggerError).not.toHaveBeenCalled();
        const logged = JSON.stringify(mockLoggerInfo.mock.calls);
        expect(logged).not.toContain('client-assertion-secret');
    });
});
