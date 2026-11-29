import { DatabaseError } from '@/fx/shared/errors';
import { SAFEHAVEN_RAIL } from '@/fx/treasury-recon/rail-statement/normalize';
import {
    runRailStatementMatchJobPromise,
    type RailMatchJobSummary,
} from '@/fx/treasury-recon/rail-statement/matcher/job';
import type {
    SafeHavenRailPullRequest,
    SafeHavenRailPullResult,
} from '@/fx/treasury-recon/rail-statement/SafeHavenRailStatementPullService';
import logger from '@/resources/logger/logtail';
import { executeSafeHavenRailStatementPull } from './executeSafeHavenRailPull';

export type SafeHavenRailMatchAfterPull = {
    status: 'complete' | 'failed';
    reconDate: string;
    rail: typeof SAFEHAVEN_RAIL;
    persisted: number;
    hardMatchCount: number;
    softProposalCount: number;
    unmatchedProviderCount: number;
    unmatchedAzzaCount: number;
    dualRailCount: number;
    exceptionCandidateCount: number;
    softAutoClosed: false;
    softAutoExplained: false;
};

export type SafeHavenRailPullThenMatchResult = SafeHavenRailPullResult & {
    match: SafeHavenRailMatchAfterPull;
};

const failedMatchSummary = (reconDate: string): SafeHavenRailMatchAfterPull => ({
    status: 'failed',
    reconDate,
    rail: SAFEHAVEN_RAIL,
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

export function toSafeHavenRailMatchAfterPull(
    summary: RailMatchJobSummary
): SafeHavenRailMatchAfterPull {
    return {
        status: 'complete',
        reconDate: summary.reconDate,
        rail: SAFEHAVEN_RAIL,
        persisted: summary.persisted,
        hardMatchCount: summary.hardMatches.length,
        softProposalCount: summary.softProposals.length,
        unmatchedProviderCount: summary.unmatchedProvider.length,
        unmatchedAzzaCount: summary.unmatchedAzza.length,
        dualRailCount: summary.dualRail.length,
        exceptionCandidateCount: summary.exceptionCandidates.length,
        softAutoClosed: false,
        softAutoExplained: false,
    };
}

export async function runSafeHavenRailMatchAfterPull(
    reconDate: string,
    lookbackDays?: number
): Promise<SafeHavenRailMatchAfterPull> {
    try {
        const summary = await runRailStatementMatchJobPromise({
            reconDate,
            rail: SAFEHAVEN_RAIL,
            lookbackDays,
        });
        const match = toSafeHavenRailMatchAfterPull(summary);

        logger.info('safehaven-rail-statement-after-pull-match: complete', {
            rail: SAFEHAVEN_RAIL,
            reconDate: match.reconDate,
            persisted: match.persisted,
            hardMatchCount: match.hardMatchCount,
            softProposalCount: match.softProposalCount,
            unmatchedProviderCount: match.unmatchedProviderCount,
            unmatchedAzzaCount: match.unmatchedAzzaCount,
            dualRailCount: match.dualRailCount,
            exceptionCandidateCount: match.exceptionCandidateCount,
            softAutoClosed: false,
            softAutoExplained: false,
        });

        return match;
    } catch (error) {
        logger.error('safehaven-rail-statement-after-pull-match: failed', {
            rail: SAFEHAVEN_RAIL,
            reconDate,
            errorCode: error instanceof DatabaseError ? error._tag : 'MATCH_FAILED',
        });
        return failedMatchSummary(reconDate);
    }
}

export async function executeSafeHavenRailStatementPullThenMatch(
    request: SafeHavenRailPullRequest = {}
): Promise<SafeHavenRailPullThenMatchResult> {
    const result = await executeSafeHavenRailStatementPull(request);
    const match = await runSafeHavenRailMatchAfterPull(result.reconDate, result.lookbackDays);
    return { ...result, match };
}
