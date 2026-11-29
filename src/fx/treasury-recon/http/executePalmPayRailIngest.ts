import { Cause, Effect, Exit, ManagedRuntime } from 'effect';
import { PalmPayRailStatementIngestService } from '@/fx/treasury-recon/rail-statement/PalmPayRailStatementIngestService';
import type {
    PalmPayRailIngestRequest,
    PalmPayRailIngestResult,
} from '@/fx/treasury-recon/rail-statement/PalmPayRailStatementIngestService';
import { PalmPayRailStatementIngestServiceLive } from '@/fx/treasury-recon/rail-statement/integration';

const runtime = ManagedRuntime.make(PalmPayRailStatementIngestServiceLive);

export async function executePalmPayRailStatementIngest(
    request: PalmPayRailIngestRequest
): Promise<PalmPayRailIngestResult> {
    const program = Effect.gen(function* () {
        const service = yield* PalmPayRailStatementIngestService;
        return yield* service.ingestForLagosDay(request);
    });

    const exit = await runtime.runPromiseExit(program);
    if (Exit.isSuccess(exit)) {
        return exit.value;
    }

    const failure = Cause.failureOption(exit.cause);
    if (failure._tag === 'Some') {
        throw failure.value;
    }

    throw new Error('PalmPay rail statement ingest failed');
}
