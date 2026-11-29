import { Effect } from 'effect';
import { RailStatementMatchService, type RailMatchRequest } from './RailStatementMatchService';
import type { ExceptionCandidate, MatchLink, MatchRunResult } from './types';

/**
 * SE-TR-RAIL-3 job — canonical matcher entrypoint.
 *
 * This job decides hard/soft/T+1 candidates and persists
 * `treasury_rail_match_artifacts`. It does not write `treasury_exceptions`.
 *
 * SafeHaven daily/Admin pull chains this job after a successful pull.
 * Ops `runRailMatch` calls POST /api/liquidity-tracking/rail-match (this job)
 * or reads the artifacts, then inserts Daily money check rows.
 *
 * Soft proposals stay `proposed` / `autoClosed: false`. Never auto-explain.
 */
export const RAIL_MATCH_JOB = 'RailStatementMatchJob';
export const RAIL_MATCH_OWNER = 'RailStatementMatchService';

export type RailMatchJobSummary = MatchRunResult & {
    persisted: number;
    matcher: typeof RAIL_MATCH_OWNER;
    job: typeof RAIL_MATCH_JOB;
    exceptionCandidates: ExceptionCandidate[];
};

export function summarizeMatchResult(
    result: MatchRunResult & { persisted: number }
): RailMatchJobSummary {
    const softProposals: MatchLink[] = result.softProposals.map((link) => ({
        ...link,
        autoClosed: false,
    }));
    return {
        ...result,
        softProposals,
        matcher: RAIL_MATCH_OWNER,
        job: RAIL_MATCH_JOB,
        exceptionCandidates: [
            ...result.dualRail,
            ...result.unmatchedProvider,
            ...result.unmatchedAzza,
        ],
    };
}

export function runRailStatementMatchJob(request: RailMatchRequest) {
    return Effect.gen(function* () {
        const matcher = yield* RailStatementMatchService;
        const result = yield* matcher.matchForLagosDay(request);
        return summarizeMatchResult(result);
    }).pipe(Effect.provide(RailStatementMatchService.Default));
}

export async function runRailStatementMatchJobPromise(request: RailMatchRequest) {
    return Effect.runPromise(runRailStatementMatchJob(request));
}
