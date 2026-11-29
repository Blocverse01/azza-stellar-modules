import { Cause, Effect, Exit, ManagedRuntime } from 'effect';
import { SafeHavenRailStatementPullService } from '@/fx/treasury-recon/rail-statement/SafeHavenRailStatementPullService';
import type {
    SafeHavenRailPullRequest,
    SafeHavenRailPullResult,
} from '@/fx/treasury-recon/rail-statement/SafeHavenRailStatementPullService';
import { SafeHavenRailStatementPullServiceLive } from '@/fx/treasury-recon/rail-statement/integration';

const runtime = ManagedRuntime.make(SafeHavenRailStatementPullServiceLive);

export async function executeSafeHavenRailStatementPull(
    request: SafeHavenRailPullRequest = {}
): Promise<SafeHavenRailPullResult> {
    const program = Effect.gen(function* () {
        const service = yield* SafeHavenRailStatementPullService;
        return yield* service.pullForLagosDay(request);
    });

    const exit = await runtime.runPromiseExit(program);
    if (Exit.isSuccess(exit)) {
        return exit.value;
    }

    const failure = Cause.failureOption(exit.cause);
    if (failure._tag === 'Some') {
        throw failure.value;
    }

    throw new Error('SafeHaven rail statement pull failed');
}
