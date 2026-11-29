const isFeatureEnabled = jest.fn(async () => true);
const peekPlatformAddressId = jest.fn((_role: string, network: string) =>
    network === 'Lisk' ? '' : 'hot-addr'
);
const alertFloatTopUpInProgress = jest.fn(async (..._args: unknown[]) => undefined);
const alertFloatTopUpFailed = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        NODE_ENV: 'test',
        WA_PHONE_NUMBER_ID: 'wa-phone',
        WEB3_ENVIRONMENT: 'mainnet',
        BLOCKRADAR_FLOAT_TOPUP_BUFFER_USDC: 1,
        BLOCKRADAR_FLOAT_TOPUP_TIMEOUT_MS: 20_000,
        BLOCKRADAR_FLOAT_TOPUP_POLL_MS: 5,
    },
}));

jest.mock('@/app/FeatureFlag/FeatureFlagService', () => ({
    __esModule: true,
    default: { isFeatureEnabled: () => isFeatureEnabled() },
}));

jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/assets', () => ({
    getBlockradarAssetId: (id: string) => `br-${id}`,
    hasBlockradarAssetId: (id: string) => id !== 'missing',
}));

jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients', () => ({
    getMasterWalletClient: jest.fn(),
    masterWalletApiConfig: {
        Base: { masterWalletId: 'wallet-base' },
        Tron: { masterWalletId: 'wallet-tron' },
        Ethereum: { masterWalletId: 'wallet-eth' },
        Polygon: { masterWalletId: 'wallet-polygon' },
        Solana: { masterWalletId: 'wallet-sol' },
        Stellar: { masterWalletId: 'wallet-xlm' },
        Lisk: { masterWalletId: '' },
        Arbitrum: { masterWalletId: 'wallet-arb' },
        Optimism: { masterWalletId: 'wallet-op' },
        Bep20: { masterWalletId: 'wallet-bep' },
        Celo: { masterWalletId: 'wallet-celo' },
        AssetChain: { masterWalletId: 'wallet-ac' },
        Arc: { masterWalletId: 'wallet-arc' },
    },
}));

jest.mock('@/runtime/platform-wallets', () => ({
    peekPlatformAddressId: (role: string, network: string) => peekPlatformAddressId(role, network),
}));

jest.mock('@/fx/blockradar-fiat/float-alerts', () => ({
    alertFloatTopUpInProgress: () => alertFloatTopUpInProgress(),
    alertFloatTopUpFailed: () => alertFloatTopUpFailed(),
}));

jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    logSync: jest.fn(),
}));

import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import {
    BlockradarMasterWalletApiClientError,
    isRejectedBeforeProcessing,
} from '@/app/Blockradar/errors';
import { logSync } from '@/resources/logger/logtail';
import {
    assessOfframpFloatAtQuote,
    canExecutePayout,
    canRefundAfterFloatTopUp,
    canStartFloatSwap,
    ensureOfframpFloatForPayout,
    FLOAT_TOPUP_USER_COPY,
    isFloatTopUpSourceSupported,
    neededBaseUsdc,
    payoutSwapAmountUsdc,
    referenceForFloatTopUp,
    shortfallUsdc,
    sourceHasFullSwapAmount,
    baseReceivedFullSwap,
    type FloatTopUpDeps,
    type FloatTopUpMetadata,
    type SwapRecord,
} from '@/fx/blockradar-fiat/float-topup';

const emojiCount = (text: string) => (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;

const rejectedBeforeProcessing = () =>
    new BlockradarMasterWalletApiClientError({
        message: 'no route',
        requestUrl: '/swaps/execute',
        statusCode: 400,
        rawJsonResponse: {},
        neverSent: true,
    });

const gaslessUnavailable = (body: Record<string, unknown> = {}) =>
    new BlockradarMasterWalletApiClientError({
        message:
            'Gasless swap unavailable: no eligible signature-only route for this token and chain pair',
        requestUrl: '/swaps/quote',
        statusCode: 400,
        rawJsonResponse: {
            statusCode: 400,
            message:
                'Gasless swap unavailable: no eligible signature-only route for this token and chain pair',
            ...body,
        },
    });

describe('float-topup funds-safety helpers', () => {
    it('never executes a payout until the swap is idle or confirmed', () => {
        expect(canExecutePayout({ kind: 'not_needed' })).toBe(true);
        expect(canExecutePayout({ kind: 'confirmed', reference: 'r', swapId: 's' })).toBe(true);
        expect(
            canExecutePayout({
                kind: 'failed',
                reference: 'r',
                reason: 'swap_failed',
                refundable: true,
            })
        ).toBe(false);
        expect(
            canExecutePayout({
                kind: 'uncertain',
                reference: 'r',
                reason: 'unknown',
                refundable: false,
            })
        ).toBe(false);
    });

    it('never refunds when the swap outcome is uncertain', () => {
        expect(
            canRefundAfterFloatTopUp({
                kind: 'failed',
                reference: 'r',
                reason: 'swap_timeout',
                refundable: true,
            })
        ).toBe(true);
        expect(
            canRefundAfterFloatTopUp({
                kind: 'uncertain',
                reference: 'r',
                reason: 'unknown',
                refundable: false,
            })
        ).toBe(false);
        expect(canRefundAfterFloatTopUp({ kind: 'not_needed' })).toBe(false);
        expect(canRefundAfterFloatTopUp({ kind: 'confirmed', reference: 'r', swapId: 's' })).toBe(
            false
        );
    });

    it('never starts a second swap when one already exists for the reference', () => {
        expect(canStartFloatSwap(null)).toBe(true);
        expect(canStartFloatSwap({ id: 's', status: 'PENDING' })).toBe(false);
        expect(canStartFloatSwap({ id: 's', status: 'SUCCESS' })).toBe(false);
        expect(canStartFloatSwap({ id: 's', status: 'FAILED' })).toBe(false);
    });

    it('uses a float-top-up reference distinct from the payout reference', () => {
        expect(referenceForFloatTopUp('tx-1')).toBe('azza-brf-float-tx-1');
        expect(referenceForFloatTopUp('tx-1')).not.toContain('azza-brf-tx-1');
    });

    it('puts 1 to 3 emojis in the pre-PIN user copy', () => {
        expect(emojiCount(FLOAT_TOPUP_USER_COPY)).toBeGreaterThanOrEqual(1);
        expect(emojiCount(FLOAT_TOPUP_USER_COPY)).toBeLessThanOrEqual(3);
    });
});

describe('isFloatTopUpSourceSupported', () => {
    it('supports Blockradar swap sources that have a hot wallet and stable asset', () => {
        expect(isFloatTopUpSourceSupported('USDT', 'Tron')).toBe(true);
        expect(isFloatTopUpSourceSupported('USDC', 'Solana')).toBe(true);
        expect(isFloatTopUpSourceSupported('USDC', 'Ethereum')).toBe(true);
        expect(isFloatTopUpSourceSupported('USDC', 'Stellar')).toBe(true);
    });

    it('rejects Base, Lisk, and assets Blockradar cannot swap to Base', () => {
        expect(isFloatTopUpSourceSupported('USDC', 'Base')).toBe(false);
        expect(isFloatTopUpSourceSupported('USDC', 'Lisk')).toBe(false);
        expect(isFloatTopUpSourceSupported('USDC', 'Tron')).toBe(false);
    });
});

describe('shortfallUsdc', () => {
    it('adds the buffer and returns zero when Base already covers the debit', () => {
        expect(neededBaseUsdc('100', 1).toString()).toBe('101');
        expect(shortfallUsdc('200', '100', 1).toString()).toBe('0');
        expect(shortfallUsdc('50', '100', 1).toString()).toBe('51');
    });
});

describe('payoutSwapAmountUsdc', () => {
    it('is the full debit, not the Base shortfall', () => {
        expect(payoutSwapAmountUsdc('100')).toBe('100');
        expect(payoutSwapAmountUsdc('50')).toBe('50');
    });
});

describe('baseReceivedFullSwap', () => {
    it('waits for the swapped full amount, not merely enough to cover the payout', () => {
        expect(baseReceivedFullSwap('101', '100', '10')).toBe(false);
        expect(baseReceivedFullSwap('110', '100', '10')).toBe(true);
        expect(baseReceivedFullSwap('100', '100')).toBe(true);
        expect(baseReceivedFullSwap('99', '100')).toBe(false);
    });
});

describe('sourceHasFullSwapAmount', () => {
    it('requires the source hot wallet to cover the full swap', () => {
        expect(sourceHasFullSwapAmount('100', '100')).toBe(true);
        expect(sourceHasFullSwapAmount('99.99', '100')).toBe(false);
    });
});

describe('assessOfframpFloatAtQuote', () => {
    const deps = (balance: string, enabled = true): Partial<FloatTopUpDeps> => ({
        isFeatureEnabled: async () => enabled,
        readBaseUsdc: async () => balance,
        config: { bufferUsdc: 1, timeoutMs: 20_000, pollMs: 5 },
    });

    beforeEach(() => {
        isFeatureEnabled.mockResolvedValue(true);
    });

    it('is not needed when the flag is off', async () => {
        const result = await assessOfframpFloatAtQuote(
            { sourceNetwork: 'Tron', sourceAsset: 'USDT', debitAmount: '100' },
            deps('1', false)
        );
        expect(result).toEqual({ kind: 'not_needed' });
    });

    it('is not needed for Base itself', async () => {
        const result = await assessOfframpFloatAtQuote(
            { sourceNetwork: 'Base', sourceAsset: 'USDC', debitAmount: '100' },
            deps('1')
        );
        expect(result).toEqual({ kind: 'not_needed' });
    });

    it('is needed when a non-Base source is short of Base USDC', async () => {
        const result = await assessOfframpFloatAtQuote(
            { sourceNetwork: 'Tron', sourceAsset: 'USDT', debitAmount: '100' },
            deps('10')
        );
        expect(result.kind).toBe('needed');
        if (result.kind === 'needed') expect(result.shortfall).toBe('91');
    });

    it('is not needed when Base already has enough', async () => {
        const result = await assessOfframpFloatAtQuote(
            { sourceNetwork: 'Tron', sourceAsset: 'USDT', debitAmount: '100' },
            deps('200')
        );
        expect(result).toEqual({ kind: 'not_needed' });
    });

    it('is unsupported for chains Blockradar cannot swap to Base', async () => {
        const result = await assessOfframpFloatAtQuote(
            { sourceNetwork: 'Lisk', sourceAsset: 'USDC', debitAmount: '100' },
            deps('1')
        );
        expect(result).toEqual({ kind: 'unsupported' });
    });
});

describe('ensureOfframpFloatForPayout', () => {
    const persist = jest.fn(async (_meta: FloatTopUpMetadata) => undefined);
    const getSwapByReference = jest.fn<FloatTopUpDeps['getSwapByReference']>(async () => null);
    const quoteSwap = jest.fn<FloatTopUpDeps['quoteSwap']>(async () => ({}));
    const executeSwap = jest.fn<FloatTopUpDeps['executeSwap']>(async () => ({
        id: 'swap-1',
        status: 'PENDING',
        confirmed: false,
    }));

    let now = 0;
    const deps = (balance = '10', credited?: string): Partial<FloatTopUpDeps> => {
        const readBaseUsdc = jest.fn<FloatTopUpDeps['readBaseUsdc']>();
        if (credited != null) {
            readBaseUsdc.mockResolvedValueOnce(balance).mockResolvedValue(credited);
        } else {
            readBaseUsdc.mockResolvedValue(balance);
        }
        return {
            isFeatureEnabled: async () => true,
            readBaseUsdc,
            readSourceBalance: async () => '1000',
            getBaseRecipientAddress: async () => '0xbase-hot',
            getSwapByReference,
            quoteSwap,
            executeSwap,
            sendInProgressAlert: async (params) => {
                await alertFloatTopUpInProgress(params);
            },
            sendFailedAlert: async (params) => {
                await alertFloatTopUpFailed(params);
            },
            nowMs: () => now,
            delay: async (ms) => {
                now += ms;
            },
            config: { bufferUsdc: 1, timeoutMs: 20, pollMs: 5 },
        };
    };

    beforeEach(() => {
        persist.mockReset();
        persist.mockResolvedValue(undefined);
        getSwapByReference.mockReset();
        quoteSwap.mockReset();
        executeSwap.mockReset();
        alertFloatTopUpInProgress.mockReset();
        alertFloatTopUpFailed.mockReset();
        (logSync as jest.Mock).mockClear();
        now = 0;
        getSwapByReference.mockResolvedValue(null);
        quoteSwap.mockResolvedValue({});
        executeSwap.mockResolvedValue({ id: 'swap-1', status: 'PENDING', confirmed: false });
    });

    const params = {
        transactionId: 'tx-1',
        sourceNetwork: 'Tron' as const,
        sourceAsset: 'USDT',
        debitAmount: '100',
        phone: '15555550001',
        persist,
    };

    it('skips the swap when Base already has enough', async () => {
        const outcome = await ensureOfframpFloatForPayout(params, deps('200'));
        expect(outcome).toEqual({ kind: 'not_needed' });
        expect(executeSwap).not.toHaveBeenCalled();
        expect(canExecutePayout(outcome)).toBe(true);
    });

    it('treats COMPLETED like SUCCESS and proceeds once Base has the full swap', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'swap-1', status: 'PENDING' })
            .mockResolvedValue({ id: 'swap-1', status: 'COMPLETED' });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
        expect(canExecutePayout(outcome)).toBe(true);
    });

    it('confirms an unrecognized swap status when Base received the full swap amount', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValue({ id: 'swap-1', status: 'TOTALLY_NEW' });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
        expect(canExecutePayout(outcome)).toBe(true);
        expect(canRefundAfterFloatTopUp(outcome)).toBe(false);
    });

    it('keeps waiting on PROCESSING even if Base already looks funded', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValue({ id: 'swap-1', status: 'PROCESSING' });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(outcome).toMatchObject({
            kind: 'failed',
            reason: 'swap_timeout',
            refundable: true,
        });
        expect(alertFloatTopUpFailed).toHaveBeenCalledWith(
            expect.objectContaining({
                reason: 'swap_timeout',
                swapId: 'swap-1',
                rawStatus: 'PROCESSING',
            })
        );
    });

    it('does not map a swap-poll parse failure to an uncertain payout outcome', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockRejectedValueOnce(new Error('invalid_value at [0].status'))
            .mockRejectedValueOnce(new Error('invalid_value at [0].status'))
            .mockResolvedValue({ id: 'swap-1', status: 'COMPLETED' });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(outcome.kind).not.toBe('uncertain');
        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
    });

    it('refunds on poll failure that lasts until timeout, instead of marking the payout unknown', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockRejectedValue(new Error('invalid_value at [0].status'));

        const outcome = await ensureOfframpFloatForPayout(params, deps('10'));

        expect(outcome).toMatchObject({
            kind: 'failed',
            reason: 'swap_timeout',
            refundable: true,
        });
        expect(canExecutePayout(outcome)).toBe(false);
        expect(canRefundAfterFloatTopUp(outcome)).toBe(true);
    });

    it('quotes and executes once, then waits until Blockradar reports SUCCESS', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'swap-1', status: 'PENDING' })
            .mockResolvedValue({ id: 'swap-1', status: 'SUCCESS', confirmed: true });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(quoteSwap).toHaveBeenCalledTimes(1);
        expect(quoteSwap).toHaveBeenCalledWith(expect.objectContaining({ gasMode: 'gasless' }));
        expect(executeSwap).toHaveBeenCalledTimes(1);
        expect(executeSwap).toHaveBeenCalledWith(
            expect.objectContaining({
                reference: 'azza-brf-float-tx-1',
                recipientAddress: '0xbase-hot',
                gasMode: 'gasless',
                amount: '100',
            })
        );
        expect(alertFloatTopUpInProgress).toHaveBeenCalled();
        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
        expect(canExecutePayout(outcome)).toBe(true);
        expect(persist).toHaveBeenCalledWith(
            expect.objectContaining({ status: 'pending', amount: '100', baseUsdcAtStart: '10' })
        );
        expect(persist).toHaveBeenCalledWith(
            expect.objectContaining({ status: 'confirmed', amount: '100' })
        );
    });

    it('swaps the full payout amount when Base is short, not only the shortfall', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValue({ id: 'swap-1', status: 'SUCCESS', confirmed: true });

        await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(quoteSwap).toHaveBeenCalledWith(expect.objectContaining({ amount: '100' }));
        expect(executeSwap).toHaveBeenCalledWith(expect.objectContaining({ amount: '100' }));
        expect(executeSwap).not.toHaveBeenCalledWith(expect.objectContaining({ amount: '91' }));
    });

    it('does not treat the payout as funded until the full swap amount has landed', async () => {
        const readBaseUsdc = jest
            .fn<FloatTopUpDeps['readBaseUsdc']>()
            .mockResolvedValueOnce('10')
            .mockResolvedValueOnce('101')
            .mockResolvedValue('110');
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValue({ id: 'swap-1', status: 'SUCCESS', confirmed: true });

        const outcome = await ensureOfframpFloatForPayout(params, {
            ...deps('10'),
            readBaseUsdc,
        });

        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
        expect(readBaseUsdc).toHaveBeenCalledTimes(4);
        await expect(readBaseUsdc.mock.results[1]?.value).resolves.toBe('101');
        await expect(readBaseUsdc.mock.results[2]?.value).resolves.toBe('110');
    });

    it('refunds when the source-chain hot wallet cannot cover the full swap', async () => {
        const outcome = await ensureOfframpFloatForPayout(params, {
            ...deps('10'),
            readSourceBalance: async () => '50',
        });

        expect(executeSwap).not.toHaveBeenCalled();
        expect(quoteSwap).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({
            kind: 'failed',
            reason: 'source_insufficient',
            refundable: true,
        });
        expect(canRefundAfterFloatTopUp(outcome)).toBe(true);
        expect(alertFloatTopUpFailed).toHaveBeenCalled();
    });

    it('does not execute a second swap when the reference already exists', async () => {
        getSwapByReference.mockResolvedValue({
            id: 'swap-existing',
            status: 'SUCCESS',
            confirmed: true,
        });

        const outcome = await ensureOfframpFloatForPayout(params, deps('110'));

        expect(executeSwap).not.toHaveBeenCalled();
        expect(quoteSwap).not.toHaveBeenCalled();
        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-existing',
        });
    });

    it('refunds when the swap fails, without executing a payout', async () => {
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValue({ id: 'swap-1', status: 'FAILED' });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10'));

        expect(outcome.kind).toBe('failed');
        expect(canExecutePayout(outcome)).toBe(false);
        expect(canRefundAfterFloatTopUp(outcome)).toBe(true);
        expect(alertFloatTopUpFailed).toHaveBeenCalled();
    });

    it('refunds on timeout when the swap never confirms', async () => {
        getSwapByReference.mockResolvedValue({ id: 'swap-1', status: 'PENDING' });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10'));

        expect(outcome).toMatchObject({ kind: 'failed', reason: 'swap_timeout', refundable: true });
        expect(canExecutePayout(outcome)).toBe(false);
        expect(canRefundAfterFloatTopUp(outcome)).toBe(true);
        expect(alertFloatTopUpFailed).toHaveBeenCalled();
    });

    it('treats an unknown execute as non-refundable so a second swap is never started', async () => {
        executeSwap.mockRejectedValue(
            new BlockradarMasterWalletApiClientError({
                message: 'timeout',
                requestUrl: '/swaps/execute',
                statusCode: 0,
                rawJsonResponse: {},
            })
        );
        getSwapByReference.mockResolvedValue(null);

        const outcome = await ensureOfframpFloatForPayout(params, deps('10'));

        expect(outcome.kind).toBe('uncertain');
        expect(canExecutePayout(outcome)).toBe(false);
        expect(canRefundAfterFloatTopUp(outcome)).toBe(false);
        expect(isRejectedBeforeProcessing(rejectedBeforeProcessing())).toBe(true);
    });

    it('retries the quote once with standard when gasless has no eligible route', async () => {
        quoteSwap.mockRejectedValueOnce(gaslessUnavailable()).mockResolvedValueOnce({});
        getSwapByReference
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'swap-1', status: 'PENDING' })
            .mockResolvedValue({ id: 'swap-1', status: 'SUCCESS', confirmed: true });

        const outcome = await ensureOfframpFloatForPayout(params, deps('10', '110'));

        expect(quoteSwap).toHaveBeenCalledTimes(2);
        expect(quoteSwap).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ gasMode: 'gasless' })
        );
        expect(quoteSwap).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ gasMode: 'standard' })
        );
        expect(executeSwap).toHaveBeenCalledTimes(1);
        expect(executeSwap).toHaveBeenCalledWith(expect.objectContaining({ gasMode: 'standard' }));
        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
        expect(alertFloatTopUpInProgress).toHaveBeenCalledWith(
            expect.objectContaining({ gasMode: 'standard' })
        );
    });

    it('refunds when both gasless and standard quotes fail, logging status and body', async () => {
        const standardFailure = new BlockradarMasterWalletApiClientError({
            message: 'no route',
            requestUrl: '/swaps/quote',
            statusCode: 400,
            rawJsonResponse: { statusCode: 400, message: 'no route', code: 'NO_ROUTE' },
        });
        quoteSwap
            .mockRejectedValueOnce(gaslessUnavailable())
            .mockRejectedValueOnce(standardFailure);

        const outcome = await ensureOfframpFloatForPayout(params, deps('10'));

        expect(quoteSwap).toHaveBeenCalledTimes(2);
        expect(executeSwap).not.toHaveBeenCalled();
        expect(outcome).toMatchObject({
            kind: 'failed',
            reason: 'swap_quote_failed',
            refundable: true,
        });
        expect(canRefundAfterFloatTopUp(outcome)).toBe(true);
        expect(alertFloatTopUpFailed).toHaveBeenCalledWith(
            expect.objectContaining({ reason: 'swap_quote_failed', gasMode: 'standard' })
        );
        expect(logSync).toHaveBeenCalledWith(
            'error',
            'Blockradar float top-up swap quote failed',
            expect.objectContaining({
                statusCode: 400,
                responseBody: expect.objectContaining({ message: 'no route' }),
                gasMode: 'standard',
            })
        );
    });

    it('does not start a swap when an in-flight pending reference already exists', async () => {
        getSwapByReference
            .mockResolvedValueOnce({ id: 'swap-1', status: 'PENDING' })
            .mockResolvedValue({ id: 'swap-1', status: 'SUCCESS', confirmed: true });

        const outcome = await ensureOfframpFloatForPayout(
            {
                ...params,
                existing: {
                    reference: 'azza-brf-float-tx-1',
                    startedAt: new Date(0).toISOString(),
                    sourceNetwork: 'Tron',
                    sourceAsset: 'USDT',
                    amount: '100',
                    baseUsdcAtStart: '10',
                    status: 'pending',
                },
            },
            deps('110')
        );

        expect(executeSwap).not.toHaveBeenCalled();
        expect(quoteSwap).not.toHaveBeenCalled();
        expect(outcome).toEqual({
            kind: 'confirmed',
            reference: 'azza-brf-float-tx-1',
            swapId: 'swap-1',
        });
    });
});
