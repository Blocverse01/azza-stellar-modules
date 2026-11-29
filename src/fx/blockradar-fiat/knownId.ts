import { eq } from 'drizzle-orm';
import { db } from '@/db/drizzle';
import { fiatPayoutTransactions } from '@/db/schema/fiat-payout';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';

const BLOCKRADAR_PROVIDERS: string[] = [
    PaymentProcessorId.BLOCKRADAR_USD,
    PaymentProcessorId.BLOCKRADAR_CAD,
    PaymentProcessorId.BLOCKRADAR_GBP,
];

// The Blockradar id recorded for a payout, from its execute marker or any Blockradar attempt.
export async function readKnownBlockradarId(transactionId: string): Promise<string | undefined> {
    const [row] = await db
        .select({
            metadata: fiatPayoutTransactions.metadata,
            providerAttempts: fiatPayoutTransactions.providerAttempts,
        })
        .from(fiatPayoutTransactions)
        .where(eq(fiatPayoutTransactions.transactionId, transactionId))
        .limit(1);
    if (!row) return undefined;
    const marker = (row.metadata as Record<string, unknown> | null)?.blockradarFiat as
        | { blockradarTransactionId?: string }
        | undefined;
    const attempts = (row.providerAttempts ?? []) as Array<{
        providerId?: string;
        providerTransactionId?: string;
    }>;
    return (
        marker?.blockradarTransactionId ||
        attempts.find(
            (attempt) =>
                BLOCKRADAR_PROVIDERS.includes(attempt.providerId ?? '') &&
                attempt.providerTransactionId
        )?.providerTransactionId ||
        undefined
    );
}
