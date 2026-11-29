import { Cause, Effect, Exit, ManagedRuntime } from 'effect';
import { HoneyCoinRailStatementPullService } from '@/fx/treasury-recon/rail-statement/HoneyCoinRailStatementPullService';
import type {
    HoneyCoinRailPullRequest,
    HoneyCoinRailPullResult,
} from '@/fx/treasury-recon/rail-statement/HoneyCoinRailStatementPullService';
import { HoneyCoinRailStatementPullServiceLive } from '@/fx/treasury-recon/rail-statement/integration';

const runtime = ManagedRuntime.make(HoneyCoinRailStatementPullServiceLive);

export async function executeHoneyCoinRailStatementPull(
    request: HoneyCoinRailPullRequest = {}
): Promise<HoneyCoinRailPullResult> {
    const program = Effect.gen(function* () {
        const service = yield* HoneyCoinRailStatementPullService;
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

    throw new Error('HoneyCoin rail statement pull failed');
}
