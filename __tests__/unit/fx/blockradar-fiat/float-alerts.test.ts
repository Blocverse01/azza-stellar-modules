const redisStore = new Map<string, string>();
const sendTechnicalIssueAlert = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: { NODE_ENV: 'test', WA_PHONE_NUMBER_ID: 'wa-phone' },
}));

jest.mock('@/cache/redis', () => ({
    __esModule: true,
    default: {
        set: jest.fn(async (key: string, value: string, ...options: unknown[]) => {
            if (options.includes('NX') && redisStore.has(key)) return null;
            redisStore.set(key, value);
            return 'OK';
        }),
        del: jest.fn(async (key: string) => (redisStore.delete(key) ? 1 : 0)),
    },
}));

jest.mock('@/app/support/whatsapp', () => ({
    sendTechnicalIssueAlert: (...args: unknown[]) => sendTechnicalIssueAlert(...args),
}));

jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    logSync: jest.fn(),
}));

import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import {
    alertFloatTopUpFailed,
    alertFloatTopUpInProgress,
    alertPayoutFloatLow,
    maskPhoneLast4,
} from '@/fx/blockradar-fiat/float-alerts';

describe('float-alerts', () => {
    beforeEach(() => {
        redisStore.clear();
        sendTechnicalIssueAlert.mockReset();
    });

    it('masks a phone to the last 4 digits', () => {
        expect(maskPhoneLast4('15555550001')).toBe('****0001');
        expect(maskPhoneLast4('+1 (415) 555-0199')).toBe('****0199');
        expect(maskPhoneLast4('12')).toBe('****');
    });

    it('includes the order, swap, amount, chain, and masked phone on the in-progress alert', async () => {
        await alertFloatTopUpInProgress({
            transactionId: 'tx-9',
            swapId: 'swap-9',
            reference: 'azza-brf-float-tx-9',
            amount: '100',
            sourceNetwork: 'Tron',
            sourceAsset: 'USDT',
            phone: '15555550001',
        });

        expect(sendTechnicalIssueAlert).toHaveBeenCalledWith(
            expect.stringContaining('Swap in progress to fill offramp order'),
            'wa-phone'
        );
        const [message] = sendTechnicalIssueAlert.mock.calls[0];
        expect(message).toContain('Order: tx-9');
        expect(message).toContain('Swap: swap-9');
        expect(message).toContain('Swapped: 100 USDT on Tron');
        expect(message).not.toContain('shortfall');
        expect(message).toContain('User: ****0001');
        expect(message).not.toContain('15555550001');
    });

    it('names the gas mode used on in-progress and failed alerts', async () => {
        await alertFloatTopUpInProgress({
            transactionId: 'tx-9',
            swapId: 'swap-9',
            reference: 'azza-brf-float-tx-9',
            amount: '100',
            sourceNetwork: 'Stellar',
            sourceAsset: 'USDC',
            phone: '15555550001',
            gasMode: 'standard',
        });
        await alertFloatTopUpFailed({
            transactionId: 'tx-9',
            reference: 'azza-brf-float-tx-9',
            reason: 'swap_quote_failed',
            amount: '100',
            sourceNetwork: 'Stellar',
            sourceAsset: 'USDC',
            phone: '15555550001',
            gasMode: 'standard',
        });

        const inProgress = String(sendTechnicalIssueAlert.mock.calls[0][0]);
        const failed = String(sendTechnicalIssueAlert.mock.calls[1][0]);
        expect(inProgress).toContain('Gas mode: standard');
        expect(inProgress).toContain('Swapped: 100 USDC on Stellar');
        expect(failed).toContain('Gas mode: standard');
        expect(failed).toContain('Swapped: 100 USDC on Stellar');
        expect(failed).not.toContain('shortfall');
        expect(failed).toContain('swap_quote_failed');
        expect(failed).toContain('User refund has been queued.');
        expect(failed).not.toContain('Refund the user if the debit settled');
    });

    it('cools down the float-low alert', async () => {
        await alertPayoutFloatLow('USD', 98);
        await alertPayoutFloatLow('USD', 50);
        expect(sendTechnicalIssueAlert).toHaveBeenCalledTimes(1);
    });
});
