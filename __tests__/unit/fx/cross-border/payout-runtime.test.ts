const selectLimit = jest.fn();

jest.mock('@/fx/fiat-payout/integration', () => ({
    offrampPayoutTransactionManagerRuntime: { kind: 'offramp' },
}));
jest.mock('@/fx/cross-border/payout/integration', () => ({
    crossBorderPayoutManagerRuntime: { kind: 'cross-border' },
}));
jest.mock('@/db/drizzle', () => {
    const chain: Record<string, unknown> = {};
    chain.select = jest.fn(() => chain);
    chain.from = jest.fn(() => chain);
    chain.where = jest.fn(() => chain);
    chain.limit = (...args: unknown[]) => selectLimit(...args);
    return { db: chain };
});

import { offrampPayoutTransactionManagerRuntime } from '@/fx/fiat-payout/integration';
import { crossBorderPayoutManagerRuntime } from '@/fx/cross-border/payout/integration';
import {
    payoutLifecycleRuntime,
    payoutLifecycleRuntimeForTransactionId,
} from '@/fx/cross-border/payout/payout-runtime';

describe('payoutLifecycleRuntime', () => {
    it('uses the cross-border runtime when metadata has a CB id', async () => {
        await expect(payoutLifecycleRuntime({ crossBorderTransactionId: 'cb-1' })).resolves.toBe(
            crossBorderPayoutManagerRuntime
        );
    });

    it('keeps the NGN/offramp runtime when metadata has no CB id', async () => {
        await expect(payoutLifecycleRuntime({})).resolves.toBe(
            offrampPayoutTransactionManagerRuntime
        );
        await expect(payoutLifecycleRuntime(undefined)).resolves.toBe(
            offrampPayoutTransactionManagerRuntime
        );
    });
});

describe('payoutLifecycleRuntimeForTransactionId', () => {
    beforeEach(() => {
        selectLimit.mockReset();
    });

    it('looks up metadata and picks the CB runtime for a cross-border payout', async () => {
        selectLimit.mockResolvedValueOnce([{ metadata: { crossBorderTransactionId: 'cb-1' } }]);
        await expect(payoutLifecycleRuntimeForTransactionId('azza-p-v3-1')).resolves.toBe(
            crossBorderPayoutManagerRuntime
        );
    });

    it('picks the offramp runtime for a regular NGN payout', async () => {
        selectLimit.mockResolvedValueOnce([{ metadata: {} }]);
        await expect(payoutLifecycleRuntimeForTransactionId('azza-p-v3-ngn')).resolves.toBe(
            offrampPayoutTransactionManagerRuntime
        );
    });
});
