import { Cause, Effect, Exit, ManagedRuntime } from 'effect';
import { BlockradarRailStatementPullService } from '@/fx/treasury-recon/rail-statement/BlockradarRailStatementPullService';
import type {
    BlockradarRailPullRequest,
    BlockradarRailPullResult,
} from '@/fx/treasury-recon/rail-statement/BlockradarRailStatementPullService';
import { BlockradarRailStatementPullServiceLive } from '@/fx/treasury-recon/rail-statement/integration';

const runtime = ManagedRuntime.make(BlockradarRailStatementPullServiceLive);

export async function executeBlockradarRailStatementPull(
    request: BlockradarRailPullRequest = {}
): Promise<BlockradarRailPullResult> {
    const program = Effect.gen(function* () {
        const service = yield* BlockradarRailStatementPullService;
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

    throw new Error('Blockradar rail statement pull failed');
}
