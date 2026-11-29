import { db } from '@/db/drizzle';
import { fiatPayoutTransactions } from '@/db/schema/fiat-payout';
import { eq, or } from 'drizzle-orm';
import type { Effect } from 'effect';
import { crossBorderTransactionIdFromMetadata } from './payout-gate';

type PayoutRuntime = {
    runPromise: <A, E>(effect: Effect.Effect<A, E, never>) => Promise<A>;
};

export async function payoutLifecycleRuntime(metadata: unknown): Promise<PayoutRuntime> {
    if (crossBorderTransactionIdFromMetadata(metadata)) {
        const { crossBorderPayoutManagerRuntime } = await import('./integration');
        return crossBorderPayoutManagerRuntime;
    }
    const { offrampPayoutTransactionManagerRuntime } = await import('@/fx/fiat-payout/integration');
    return offrampPayoutTransactionManagerRuntime;
}

export async function payoutLifecycleRuntimeForTransactionId(transactionId: string) {
    const [row] = await db
        .select({ metadata: fiatPayoutTransactions.metadata })
        .from(fiatPayoutTransactions)
        .where(
            or(
                eq(fiatPayoutTransactions.transactionId, transactionId),
                eq(fiatPayoutTransactions.id, transactionId)
            )
        )
        .limit(1);
    return payoutLifecycleRuntime(row?.metadata);
}

export async function runPayoutLifecycle<A, E, R>(
    metadata: unknown,
    program: Effect.Effect<A, E, R>
): Promise<A> {
    const runtime = await payoutLifecycleRuntime(metadata);
    return runtime.runPromise(program as Effect.Effect<A, E, never>);
}

export async function runPayoutLifecycleForTransactionId<A, E, R>(
    transactionId: string,
    program: Effect.Effect<A, E, R>
): Promise<A> {
    const runtime = await payoutLifecycleRuntimeForTransactionId(transactionId);
    return runtime.runPromise(program as Effect.Effect<A, E, never>);
}
