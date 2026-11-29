import { Worker, type ConnectionOptions } from 'bullmq';
import { z } from 'zod';
import env from '@/constants/env';
import { BAD_REQUEST, INTERNAL_SERVER_ERROR, OK } from '@/constants/status-codes';
import { queues } from '@/background-processing/queues';
import { QueueNames } from '@/background-processing/types';
import logger, { logSync } from '@/resources/logger/logtail';
import { verifyBlockradarWebhookSignature } from '@/app/Blockradar/webhookSignature';
import { BLOCKRADAR_FIAT_CORRIDORS, corridorFor, transactionIdFromReference } from './payout';

const EVENT_PREFIX = 'offramp.';

const fiatPayoutEventSchema = z.object({
    event: z.string().startsWith(EVENT_PREFIX),
    data: z.object({
        id: z.string().min(1),
        reference: z.string().nullable().optional(),
        currency: z.string().nullable().optional(),
        toCurrency: z.string().nullable().optional(),
    }),
});

// Only ids go on the queue: the payload's beneficiary block holds the recipient's bank details.
export type BlockradarFiatPayoutWebhookJobData = {
    event: string;
    blockradarTransactionId: string;
    transactionId: string;
    currency: string;
};

export const isBlockradarFiatPayoutEvent = (body: unknown): boolean =>
    typeof (body as { event?: unknown } | null)?.event === 'string' &&
    (body as { event: string }).event.startsWith(EVENT_PREFIX);

export async function acceptBlockradarFiatPayoutWebhook(params: {
    rawBody: string | undefined;
    signatureHeader: string | string[] | undefined;
}): Promise<{ status: number; body: string; enqueued: boolean }> {
    const signature = Array.isArray(params.signatureHeader)
        ? params.signatureHeader[0]
        : params.signatureHeader;
    if (
        !params.rawBody ||
        !signature ||
        !verifyBlockradarWebhookSignature(
            params.rawBody,
            signature,
            env.BLOCKRADAR_MASTER_WALLET_API_KEY
        )
    ) {
        logSync('warn', 'Blockradar fiat payout webhook rejected: invalid signature');
        return { status: BAD_REQUEST, body: 'invalid_signature', enqueued: false };
    }

    let json: unknown;
    try {
        json = JSON.parse(params.rawBody);
    } catch {
        return { status: BAD_REQUEST, body: 'invalid_json', enqueued: false };
    }
    const parsed = fiatPayoutEventSchema.safeParse(json);
    if (!parsed.success) {
        logSync('error', 'Blockradar fiat payout webhook rejected: unexpected payload shape', {
            fields: parsed.error.issues.map((issue) => issue.path.join('.')),
        });
        return { status: BAD_REQUEST, body: 'invalid_payload', enqueued: false };
    }

    const { event, data } = parsed.data;
    const transactionId = transactionIdFromReference(data.reference);
    // Other off-ramps on the same wallets (e.g. legacy naira) are not ours to confirm.
    if (!transactionId) return { status: OK, body: 'ignored', enqueued: false };

    // The worker re-reads the transaction, which decides the corridor; the body's currency is only a hint.
    const currency = (data.toCurrency ?? data.currency ?? '').toUpperCase();
    if (!corridorFor(currency)) {
        logSync('warn', 'Blockradar fiat payout webhook has an unexpected currency', {
            event,
            transactionId,
            currency,
        });
    }

    const job: BlockradarFiatPayoutWebhookJobData = {
        event,
        blockradarTransactionId: data.id,
        transactionId,
        currency,
    };
    try {
        await queues.processBlockradarFiatPayoutWebhook.add(`fiat payout ${event}`, job, {
            jobId: `brf_${data.id}_${event.replace(/\W/g, '_')}`,
            attempts: 8,
            backoff: { type: 'exponential', delay: 2000 },
        });
    } catch (error) {
        logger.error('Blockradar fiat payout webhook enqueue failed', {
            error,
            transactionId,
            event,
        });
        return { status: INTERNAL_SERVER_ERROR, body: 'enqueue_failed', enqueued: false };
    }
    return { status: OK, body: 'accepted', enqueued: true };
}

export async function processBlockradarFiatPayoutWebhook(
    job: BlockradarFiatPayoutWebhookJobData
): Promise<boolean> {
    const corridor = corridorFor(job.currency) ?? BLOCKRADAR_FIAT_CORRIDORS.USD;

    const { Effect } = await import('effect');
    const { offrampPayoutTransactionManagerRuntime } = await import('@/fx/fiat-payout/integration');
    const { WebhookOrchestrationService } =
        await import('@/fx/fiat-payout/provider-confirmation/WebhookOrchestrationService');
    const { FiatPayoutTransactionStorageService } =
        await import('@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService');

    const result = await offrampPayoutTransactionManagerRuntime.runPromise(
        Effect.gen(function* () {
            const storage = yield* FiatPayoutTransactionStorageService;
            const transaction = yield* storage.getTransactionById(job.transactionId);
            // The payout's own provider decides which attempt is confirmed; the body's currency is only a hint.
            const providerId = Object.values(BLOCKRADAR_FIAT_CORRIDORS).some(
                (candidate) => candidate.providerId === transaction?.currentProvider
            )
                ? (transaction!.currentProvider as typeof corridor.providerId)
                : corridor.providerId;
            const orchestration = yield* WebhookOrchestrationService;
            return yield* orchestration.processIncomingWebhook(providerId, {
                providerId,
                transactionId: job.transactionId,
                status: job.event,
                timestamp: new Date().toISOString(),
                data: { blockradarTransactionId: job.blockradarTransactionId, event: job.event },
            });
        })
    );
    // processIncomingWebhook swallows errors; throwing makes BullMQ retry instead of dropping the result.
    if (!result.success) {
        throw new Error(`Blockradar fiat payout confirmation not applied for ${job.transactionId}`);
    }
    return true;
}

export const createBlockradarFiatPayoutWebhookWorker = (connection: ConnectionOptions) => {
    const worker = new Worker<BlockradarFiatPayoutWebhookJobData, boolean>(
        QueueNames.blockradarFiatPayoutWebhook,
        async (job) => processBlockradarFiatPayoutWebhook(job.data),
        { connection }
    );
    worker.on('completed', (job, applied) => {
        logSync('info', 'Blockradar fiat payout webhook processed', {
            event: job.data.event,
            transactionId: job.data.transactionId,
            blockradarTransactionId: job.data.blockradarTransactionId,
            applied,
        });
    });
    worker.on('failed', (job, error) => {
        logSync('error', 'Blockradar fiat payout webhook failed', {
            event: job?.data.event,
            transactionId: job?.data.transactionId,
            attemptsMade: job?.attemptsMade,
            error: error.message,
        });
    });
    return worker;
};
