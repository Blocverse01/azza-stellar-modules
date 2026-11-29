import crypto from 'node:crypto';

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: { BLOCKRADAR_MASTER_WALLET_API_KEY: 'test-master-key' },
}));

const queueAdd = jest.fn();
jest.mock('@/background-processing/queues', () => ({
    queues: { processBlockradarFiatPayoutWebhook: { add: queueAdd } },
}));

jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
    logSync: jest.fn(),
}));

const runPromise = jest.fn();
jest.mock('@/fx/fiat-payout/integration', () => ({
    offrampPayoutTransactionManagerRuntime: {
        runPromise: (...args: unknown[]) => runPromise(...args),
    },
}));
jest.mock('@/fx/fiat-payout/provider-confirmation/WebhookOrchestrationService', () => ({
    WebhookOrchestrationService: {},
}));

import {
    acceptBlockradarFiatPayoutWebhook,
    isBlockradarFiatPayoutEvent,
    processBlockradarFiatPayoutWebhook,
} from '@/fx/blockradar-fiat/webhook';

const sign = (raw: string, key = 'test-master-key') =>
    crypto.createHmac('sha512', key).update(raw).digest('hex');

// Shape from Blockradar's withdraw-fiat docs: the beneficiary block carries bank details.
const body = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
        event: 'offramp.success',
        data: {
            id: 'br-tx-1',
            reference: 'azza-brf-tx-1',
            currency: 'USD',
            toCurrency: 'USD',
            status: 'SUCCESS',
            beneficiary: { name: 'Ada Obi', institutionAccountIdentifier: '000123456789' },
            ...overrides,
        },
    });

beforeEach(() => {
    jest.clearAllMocks();
    queueAdd.mockResolvedValue({});
});

describe('isBlockradarFiatPayoutEvent', () => {
    it('matches offramp events only', () => {
        expect(isBlockradarFiatPayoutEvent({ event: 'offramp.failed' })).toBe(true);
        expect(isBlockradarFiatPayoutEvent({ event: 'withdraw.success' })).toBe(false);
        expect(isBlockradarFiatPayoutEvent(null)).toBe(false);
    });
});

describe('acceptBlockradarFiatPayoutWebhook', () => {
    it('queues only ids for one of our payouts', async () => {
        const raw = body();

        await expect(
            acceptBlockradarFiatPayoutWebhook({ rawBody: raw, signatureHeader: sign(raw) })
        ).resolves.toEqual({ status: 200, body: 'accepted', enqueued: true });

        expect(queueAdd).toHaveBeenCalledWith(
            'fiat payout offramp.success',
            {
                event: 'offramp.success',
                blockradarTransactionId: 'br-tx-1',
                transactionId: 'tx-1',
                currency: 'USD',
            },
            expect.objectContaining({ jobId: 'brf_br-tx-1_offramp_success', attempts: 8 })
        );
        expect(JSON.stringify(queueAdd.mock.calls[0])).not.toContain('000123456789');
    });

    it('rejects a bad signature', async () => {
        const raw = body();

        const result = await acceptBlockradarFiatPayoutWebhook({
            rawBody: raw,
            signatureHeader: sign(raw, 'wallet-key'),
        });

        expect(result.status).toBe(400);
        expect(queueAdd).not.toHaveBeenCalled();
    });

    it('acknowledges another off-ramp on the same wallet without queueing it', async () => {
        const raw = body({ reference: 'naira-123' });

        await expect(
            acceptBlockradarFiatPayoutWebhook({ rawBody: raw, signatureHeader: sign(raw) })
        ).resolves.toEqual({ status: 200, body: 'ignored', enqueued: false });
        expect(queueAdd).not.toHaveBeenCalled();
    });

    it('still queues our payout when the body reports an unexpected currency', async () => {
        const raw = body({ currency: 'USDC', toCurrency: undefined });

        await expect(
            acceptBlockradarFiatPayoutWebhook({ rawBody: raw, signatureHeader: sign(raw) })
        ).resolves.toMatchObject({ status: 200, enqueued: true });
        expect(queueAdd).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({ transactionId: 'tx-1', currency: 'USDC' }),
            expect.anything()
        );
    });

    it('rejects a signed payload without a transaction id', async () => {
        const raw = JSON.stringify({
            event: 'offramp.success',
            data: { reference: 'azza-brf-tx-1' },
        });

        const result = await acceptBlockradarFiatPayoutWebhook({
            rawBody: raw,
            signatureHeader: sign(raw),
        });

        expect(result).toEqual({ status: 400, body: 'invalid_payload', enqueued: false });
    });

    it('answers 500 when the job cannot be queued, so Blockradar retries', async () => {
        queueAdd.mockRejectedValue(new Error('redis down'));
        const raw = body();

        const result = await acceptBlockradarFiatPayoutWebhook({
            rawBody: raw,
            signatureHeader: sign(raw),
        });

        expect(result.status).toBe(500);
    });
});

describe('processBlockradarFiatPayoutWebhook', () => {
    const job = {
        event: 'offramp.success',
        blockradarTransactionId: 'br-tx-1',
        transactionId: 'tx-1',
        currency: 'USD',
    };

    it('throws when the confirmation was not applied, so BullMQ retries', async () => {
        runPromise.mockResolvedValue({ success: false, transactionId: 'tx-1' });

        await expect(processBlockradarFiatPayoutWebhook(job)).rejects.toThrow(
            'confirmation not applied for tx-1'
        );
    });

    it('succeeds when the confirmation was applied', async () => {
        runPromise.mockResolvedValue({ success: true, transactionId: 'tx-1' });

        await expect(processBlockradarFiatPayoutWebhook(job)).resolves.toBe(true);
    });
});
