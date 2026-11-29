import FeatureFlagService from '@/app/FeatureFlag/FeatureFlagService';
import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import {
    executeSafeHavenRailStatementPullThenMatch,
    type SafeHavenRailMatchAfterPull,
    type SafeHavenRailPullThenMatchResult,
} from '@/fx/treasury-recon/http/executeSafeHavenRailPullThenMatch';
import { SAFEHAVEN_RAIL } from '@/fx/treasury-recon/rail-statement/normalize';
import logger from '@/resources/logger/logtail';
import { LAGOS_TIME_ZONE, previousLagosDate } from './dates';

/** 00:15 Africa/Lagos — previous Lagos day is closed; SafeHaven T+1 lookback still covers D-1. */
export const SAFEHAVEN_RAIL_DAILY_PULL_CRON = '15 0 * * *';
export const SAFEHAVEN_RAIL_DAILY_PULL_TZ = LAGOS_TIME_ZONE;
export const SAFEHAVEN_RAIL_DAILY_PULL_SCHEDULER_ID = 'safehaven-rail-statement-daily-pull';

export type DailySafeHavenRailPullSkipped = {
    skipped: true;
    reason: 'flag_disabled';
};

export type DailySafeHavenRailPullRan = {
    skipped: false;
    reconDate: string;
    fromDate: string;
    toDate: string;
    status: 'complete' | 'partial';
    transferBatchId: string;
    transferRowCount: number;
    transferUpsertedRowCount: number;
    statementBatchId: string | null;
    statementRowCount: number | null;
    statementUpsertedRowCount: number | null;
    statementFailed: boolean;
    payoutInwardsBatchId: string | null;
    payoutInwardsRowCount: number | null;
    payoutInwardsFailed: boolean;
    collectionSkipped: boolean;
    collectionSkipReason: string | null;
    collectionAccountNumberLast4: string | null;
    collectionStatementBatchId: string | null;
    collectionInwardsBatchId: string | null;
    collectionFailed: boolean;
    match: SafeHavenRailMatchAfterPull;
};

export type DailySafeHavenRailPullOutcome =
    | DailySafeHavenRailPullSkipped
    | DailySafeHavenRailPullRan;

const toRanOutcome = (result: SafeHavenRailPullThenMatchResult): DailySafeHavenRailPullRan => {
    const extraFailed =
        result.payoutInwardsError !== null ||
        result.collection.inwardsError !== null ||
        result.collection.statementError !== null;
    return {
        skipped: false,
        reconDate: result.reconDate,
        fromDate: result.fromDate,
        toDate: result.toDate,
        status: result.statementError !== null || extraFailed ? 'partial' : 'complete',
        transferBatchId: result.transfers.batch.id,
        transferRowCount: result.transfers.batch.rowCount,
        transferUpsertedRowCount: result.transfers.upsertedRowCount,
        statementBatchId: result.statement?.batch.id ?? null,
        statementRowCount: result.statement?.batch.rowCount ?? null,
        statementUpsertedRowCount: result.statement?.upsertedRowCount ?? null,
        statementFailed: result.statementError !== null,
        payoutInwardsBatchId: result.payoutInwards?.batch.id ?? null,
        payoutInwardsRowCount: result.payoutInwards?.batch.rowCount ?? null,
        payoutInwardsFailed: result.payoutInwardsError !== null,
        collectionSkipped: result.collection.skipped,
        collectionSkipReason: result.collection.skipReason,
        collectionAccountNumberLast4: result.collection.accountNumberLast4,
        collectionStatementBatchId: result.collection.statement?.batch.id ?? null,
        collectionInwardsBatchId: result.collection.inwards?.batch.id ?? null,
        collectionFailed:
            result.collection.statementError !== null || result.collection.inwardsError !== null,
        match: result.match,
    };
};

export async function runDailySafeHavenRailStatementPull(
    now = new Date()
): Promise<DailySafeHavenRailPullOutcome> {
    const enabled = await FeatureFlagService.isFeatureEnabled(
        FeatureFlagKey.TREASURY_RECON_ENABLED
    );
    if (!enabled) {
        logger.info('safehaven-rail-statement-daily-pull: skipped', {
            reason: 'TREASURY_RECON_ENABLED_off',
        });
        return { skipped: true, reason: 'flag_disabled' };
    }

    const reconDate = previousLagosDate(now);

    logger.info('safehaven-rail-statement-daily-pull: starting', {
        rail: SAFEHAVEN_RAIL,
        reconDate,
        tz: SAFEHAVEN_RAIL_DAILY_PULL_TZ,
    });

    const result = await executeSafeHavenRailStatementPullThenMatch({ reconDate });
    const outcome = toRanOutcome(result);

    logger.info('safehaven-rail-statement-daily-pull: complete', {
        rail: SAFEHAVEN_RAIL,
        reconDate: outcome.reconDate,
        fromDate: outcome.fromDate,
        toDate: outcome.toDate,
        status: outcome.status,
        transferBatchId: outcome.transferBatchId,
        transferRowCount: outcome.transferRowCount,
        transferUpsertedRowCount: outcome.transferUpsertedRowCount,
        statementBatchId: outcome.statementBatchId,
        statementRowCount: outcome.statementRowCount,
        statementUpsertedRowCount: outcome.statementUpsertedRowCount,
        statementFailed: outcome.statementFailed,
        payoutInwardsBatchId: outcome.payoutInwardsBatchId,
        payoutInwardsRowCount: outcome.payoutInwardsRowCount,
        payoutInwardsFailed: outcome.payoutInwardsFailed,
        collectionSkipped: outcome.collectionSkipped,
        collectionSkipReason: outcome.collectionSkipReason,
        collectionAccountNumberLast4: outcome.collectionAccountNumberLast4,
        collectionStatementBatchId: outcome.collectionStatementBatchId,
        collectionInwardsBatchId: outcome.collectionInwardsBatchId,
        collectionFailed: outcome.collectionFailed,
        matchStatus: outcome.match.status,
        matchPersisted: outcome.match.persisted,
        hardMatchCount: outcome.match.hardMatchCount,
        softProposalCount: outcome.match.softProposalCount,
        exceptionCandidateCount: outcome.match.exceptionCandidateCount,
        softAutoClosed: false,
        softAutoExplained: false,
    });

    return outcome;
}
