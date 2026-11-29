jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        NODE_ENV: 'test',
        LOG_TAIL_SOURCE_TOKEN: 'test-token',
        WA_PHONE_NUMBER_ID: '1001588789704158',
    },
}));

jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    logSync: jest.fn(),
    getLogger: jest.fn(),
}));

jest.mock('@/db/drizzle', () => ({ db: {} }));

jest.mock('@/fx/fiat-payout/provider-confirmation/ProviderConfirmationService', () => {
    const { Context } = jest.requireActual<typeof import('effect')>('effect');
    class ProviderConfirmationService extends Context.Tag('fx/ProviderConfirmationService')<
        ProviderConfirmationService,
        { applyConfirmation: (...args: unknown[]) => unknown }
    >() {}
    return { ProviderConfirmationService };
});

jest.mock('@/fx/fiat-payout/provider-confirmation/WebhookOrchestrationService', () => {
    const { Context } = jest.requireActual<typeof import('effect')>('effect');
    class WhatsAppBusinessConfig extends Context.Tag('WhatsAppBusinessConfig')<
        WhatsAppBusinessConfig,
        { businessPhoneNumberId: string }
    >() {}
    return { WhatsAppBusinessConfig };
});

import { describe, expect, it, jest } from '@jest/globals';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { ProviderConfirmationService } from '@/fx/fiat-payout/provider-confirmation/ProviderConfirmationService';
import { WhatsAppBusinessConfig } from '@/fx/fiat-payout/provider-confirmation/WebhookOrchestrationService';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import {
    BlockradarFiatReconcilerService,
    NOT_FOUND_FAIL_AFTER_MS,
} from '@/fx/blockradar-fiat/BlockradarFiatReconcilerService';
import { BlockradarFiatDeps } from '@/fx/blockradar-fiat/payout';
import { BlockradarFiatApiError } from '@/fx/blockradar-fiat/errors';
import { createFiatPayoutTransaction } from '../../../helpers/fiat-payout-factories';
import { createInMemoryFiatPayoutTransactionStorage } from '../../../helpers/fiat-payout-storage-stub';

const TX_ID = 'tx-rec-1';
const REFERENCE = `azza-brf-${TX_ID}`;
const NOW = new Date('2026-11-08T12:00:00.000Z');
const EXECUTED_AT = new Date(NOW.getTime() - NOT_FOUND_FAIL_AFTER_MS - 1000).toISOString();

const attempt = (attemptedAt: string, providerTransactionId?: string) => ({
    providerId: PaymentProcessorId.BLOCKRADAR_USD,
    attemptedAt: new Date(attemptedAt),
    status: 'uncertain',
    ...(providerTransactionId && { providerTransactionId }),
});

const setup = (
    overrides: Record<string, unknown> = {},
    marker: Record<string, unknown> | null = {
        reference: REFERENCE,
        executeAttemptedAt: EXECUTED_AT,
    }
) => {
    const { service: storage, store } = createInMemoryFiatPayoutTransactionStorage([
        createFiatPayoutTransaction({
            transactionId: TX_ID,
            status: 'verifying',
            currentProvider: PaymentProcessorId.BLOCKRADAR_USD,
            providerAttempts: [attempt('2026-11-08T10:00:00.000Z')],
            metadata: marker ? { blockradarFiat: marker } : {},
            ...overrides,
        } as never),
    ]);
    const findTransactionByReference = jest.fn(
        async (..._args: unknown[]): Promise<unknown> => null
    );
    const getTransaction = jest.fn(async (..._args: unknown[]): Promise<unknown> => {
        throw new Error('not expected');
    });
    const observations: string[] = [];
    const applyConfirmation = jest.fn((..._args: unknown[]) => Effect.succeed(undefined));

    const layer = BlockradarFiatReconcilerService.Default.pipe(
        Layer.provide(
            Layer.succeed(BlockradarFiatDeps, {
                client: { findTransactionByReference, getTransaction } as never,
                getCustomerId: async () => null,
                isKycApproved: async () => false,
                recordNotFound: async (_id: string, at: Date) => {
                    observations.push(at.toISOString());
                    return [...observations];
                },
                clearNotFound: async () => {
                    observations.length = 0;
                },
            })
        ),
        Layer.provide(Layer.succeed(ProviderConfirmationService, { applyConfirmation } as never)),
        Layer.provide(Layer.succeed(FiatPayoutTransactionStorageService, storage)),
        Layer.provide(Layer.succeed(WhatsAppBusinessConfig, { businessPhoneNumberId: 'biz-phone' }))
    );
    const reconcile = async () => {
        const runtime = ManagedRuntime.make(layer);
        try {
            return await runtime.runPromise(
                Effect.gen(function* () {
                    const reconciler = yield* BlockradarFiatReconcilerService;
                    return yield* reconciler.reconcileTransaction(TX_ID, NOW);
                })
            );
        } finally {
            await runtime.dispose();
        }
    };
    return {
        store,
        findTransactionByReference,
        getTransaction,
        observations,
        applyConfirmation,
        reconcile,
    };
};

const confirmation = (applyConfirmation: jest.Mock) =>
    applyConfirmation.mock.calls[0]?.[1] as Record<string, unknown>;

describe('BlockradarFiatReconcilerService.reconcileTransaction', () => {
    it.each([
        ['complete', 'SUCCESS'],
        ['failed', 'FAILED'],
    ])('applies a %s payout found by reference', async (expected, status) => {
        const { findTransactionByReference, applyConfirmation, reconcile } = setup();
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status,
        });

        await expect(reconcile()).resolves.toEqual({ applied: true, status: expected });

        expect(findTransactionByReference).toHaveBeenCalledWith(REFERENCE);
        expect(applyConfirmation).toHaveBeenCalledWith(
            TX_ID,
            expect.objectContaining({
                providerId: PaymentProcessorId.BLOCKRADAR_USD,
                providerTransactionId: 'br-tx-1',
                status: expected,
                confirmationMethod: 'poll',
            }),
            'biz-phone',
            { requiresVerification: false }
        );
    });

    it('leaves a verifying payout alone while Blockradar is still processing it', async () => {
        const { findTransactionByReference, applyConfirmation, reconcile } = setup();
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status: 'PENDING',
        });

        await expect(reconcile()).resolves.toMatchObject({
            applied: false,
            reason: 'still_processing',
        });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('moves a payout wrongly reset to pending back to processing when Blockradar has it', async () => {
        const { findTransactionByReference, applyConfirmation, reconcile } = setup({
            status: 'pending',
        });
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status: 'PENDING',
        });

        await expect(reconcile()).resolves.toEqual({ applied: true, status: 'processing' });
        expect(confirmation(applyConfirmation)).toMatchObject({ status: 'processing' });
    });

    it('fails a payout Blockradar never received after repeated not-found checks over 30 minutes', async () => {
        const { store, observations, applyConfirmation, reconcile } = setup(
            { status: 'pending' },
            {
                reference: REFERENCE,
                executeAttemptedAt: new Date(NOW.getTime() - 60 * 60_000).toISOString(),
            }
        );
        observations.push(
            new Date(NOW.getTime() - 40 * 60_000).toISOString(),
            new Date(NOW.getTime() - 20 * 60_000).toISOString()
        );

        await expect(reconcile()).resolves.toEqual({ applied: true, status: 'failed' });

        expect(confirmation(applyConfirmation)).toMatchObject({
            status: 'failed',
            providerTransactionId: '',
            providerErrorCode: 'BLOCKRADAR_PAYOUT_NOT_FOUND',
        });
        expect(store.get(TX_ID)?.providerAttempts[0].providerTransactionId).toBe('');
    });

    it.each([
        ['one not-found check', []],
        ['three checks within a few minutes', [-6, -3]],
        ['only two checks, even 40 minutes apart', [-40]],
    ])('does not fail on %s', async (_label, minutesAgo) => {
        const { observations, applyConfirmation, reconcile } = setup({ status: 'pending' });
        for (const minutes of minutesAgo as number[]) {
            observations.push(new Date(NOW.getTime() + minutes * 60_000).toISOString());
        }

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason: 'waiting' });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('re-reads a payout by its known Blockradar id when the reference lookup is empty', async () => {
        const { getTransaction, applyConfirmation, reconcile } = setup(
            { status: 'verifying' },
            {
                reference: REFERENCE,
                executeAttemptedAt: EXECUTED_AT,
                blockradarTransactionId: 'br-tx-9',
            }
        );
        getTransaction.mockResolvedValue({
            id: 'br-tx-9',
            reference: REFERENCE,
            status: 'SUCCESS',
        });

        await expect(reconcile()).resolves.toEqual({ applied: true, status: 'complete' });
        expect(getTransaction).toHaveBeenCalledWith('br-tx-9');
        expect(confirmation(applyConfirmation)).toMatchObject({ providerTransactionId: 'br-tx-9' });
    });

    it.each([
        ['on the marker', { blockradarTransactionId: 'br-tx-9' }, {}],
        [
            'on an attempt',
            {},
            { providerAttempts: [attempt('2026-11-08T10:00:00.000Z', 'br-tx-9')] },
        ],
    ])(
        'never fails a payout with a known Blockradar id %s that cannot be read',
        async (_label, markerExtra, overrides) => {
            const { observations, applyConfirmation, reconcile } = setup(
                { status: 'pending', ...overrides },
                { reference: REFERENCE, executeAttemptedAt: EXECUTED_AT, ...markerExtra }
            );
            observations.push(
                new Date(NOW.getTime() - 40 * 60_000).toISOString(),
                new Date(NOW.getTime() - 20 * 60_000).toISOString()
            );

            await expect(reconcile()).resolves.toMatchObject({
                applied: false,
                reason: 'known_id_unreadable',
            });
            expect(applyConfirmation).not.toHaveBeenCalled();
        }
    );

    it('never fails a payout that was ever processing, even after the timeout moved it to verifying', async () => {
        const { observations, applyConfirmation, reconcile } = setup({
            status: 'verifying',
            providerAttempts: [
                {
                    ...attempt('2026-11-08T10:00:00.000Z'),
                    processingAt: new Date('2026-11-08T10:01:00.000Z'),
                },
            ],
        });
        observations.push(
            new Date(NOW.getTime() - 40 * 60_000).toISOString(),
            new Date(NOW.getTime() - 20 * 60_000).toISOString()
        );

        await expect(reconcile()).resolves.toMatchObject({
            applied: false,
            reason: 'accepted_not_found',
        });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('flags but never settles a payout with an execute marker and no provider', async () => {
        const { findTransactionByReference, applyConfirmation, reconcile } = setup({
            status: 'pending',
            currentProvider: null,
        });
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status: 'SUCCESS',
        });

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason: 'orphan' });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('reports a rate-limited lookup so the sweep can back off', async () => {
        const { findTransactionByReference, reconcile } = setup({ status: 'pending' });
        findTransactionByReference.mockRejectedValue(
            new BlockradarFiatApiError({
                message: 'slow down',
                statusCode: 429,
                path: '/transactions',
                outcome: 'rejected',
            })
        );

        await expect(reconcile()).resolves.toMatchObject({
            reason: 'lookup_failed',
            rateLimited: true,
        });
    });

    it('waits while the execute attempt is recent', async () => {
        const { applyConfirmation, reconcile } = setup(
            { status: 'pending' },
            {
                reference: REFERENCE,
                executeAttemptedAt: new Date(NOW.getTime() - 60_000).toISOString(),
            }
        );

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason: 'waiting' });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('never fails a payout that was never sent to execute', async () => {
        const { applyConfirmation, reconcile } = setup({ status: 'pending' }, null);

        await expect(reconcile()).resolves.toMatchObject({
            applied: false,
            reason: 'never_executed',
        });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('never fails a processing payout just because the lookup finds nothing', async () => {
        const { applyConfirmation, reconcile } = setup({ status: 'processing' });

        await expect(reconcile()).resolves.toMatchObject({
            applied: false,
            reason: 'accepted_not_found',
        });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('changes nothing when the lookup fails', async () => {
        const { findTransactionByReference, applyConfirmation, reconcile } = setup({
            status: 'pending',
        });
        findTransactionByReference.mockRejectedValue(
            new Error('Blockradar ignored the reference filter')
        );

        await expect(reconcile()).resolves.toMatchObject({
            applied: false,
            reason: 'lookup_failed',
        });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it.each([
        ['a finished payout', { status: 'complete' }, 'not_open'],
        ['another provider', { currentProvider: PaymentProcessorId.BRAILS_KES }, 'not_blockradar'],
    ])('skips %s', async (_label, overrides, reason) => {
        const { findTransactionByReference, reconcile } = setup(overrides);

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason });
        expect(findTransactionByReference).not.toHaveBeenCalled();
    });

    it('never re-labels an attempt that already carries a provider id', async () => {
        const { store, findTransactionByReference, reconcile } = setup({
            providerAttempts: [
                attempt('2026-11-08T09:00:00.000Z', 'br-tx-old'),
                attempt('2026-11-08T10:00:00.000Z', 'br-tx-other'),
            ],
        });
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status: 'SUCCESS',
        });

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason: 'no_attempt' });
        expect(store.get(TX_ID)!.providerAttempts.map((a) => a.providerTransactionId)).toEqual([
            'br-tx-old',
            'br-tx-other',
        ]);
    });

    it('keeps the Blockradar id and forgets earlier misses as soon as it sees the payout', async () => {
        const { store, observations, findTransactionByReference, reconcile } = setup();
        observations.push(new Date(NOW.getTime() - 20 * 60_000).toISOString());
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status: 'PENDING',
        });

        await expect(reconcile()).resolves.toMatchObject({ reason: 'still_processing' });

        expect(store.get(TX_ID)!.providerAttempts[0].providerTransactionId).toBe('br-tx-1');
        expect(observations).toEqual([]);
    });

    it('ignores misses recorded before the latest execute attempt', async () => {
        const { observations, applyConfirmation, reconcile } = setup({ status: 'pending' });
        observations.push(
            new Date(NOW.getTime() - 50 * 60_000).toISOString(),
            new Date(NOW.getTime() - 40 * 60_000).toISOString()
        );

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason: 'waiting' });
        expect(applyConfirmation).not.toHaveBeenCalled();
    });

    it('reads by the known id when the reference lookup itself fails', async () => {
        const { findTransactionByReference, getTransaction, applyConfirmation, reconcile } = setup(
            { status: 'verifying' },
            {
                reference: REFERENCE,
                executeAttemptedAt: EXECUTED_AT,
                blockradarTransactionId: 'br-tx-9',
            }
        );
        findTransactionByReference.mockRejectedValue(new Error('down'));
        getTransaction.mockResolvedValue({
            id: 'br-tx-9',
            reference: REFERENCE,
            status: 'SUCCESS',
        });

        await expect(reconcile()).resolves.toEqual({ applied: true, status: 'complete' });
        expect(confirmation(applyConfirmation)).toMatchObject({ providerTransactionId: 'br-tx-9' });
    });

    it('treats an ignored reference filter as an alert, not a rate limit', async () => {
        const { findTransactionByReference, reconcile } = setup({ status: 'pending' });
        findTransactionByReference.mockRejectedValue(
            new BlockradarFiatApiError({
                message: 'Blockradar ignored the reference filter',
                statusCode: 200,
                path: '/transactions',
                outcome: 'not_sent',
                code: 'REFERENCE_FILTER_IGNORED',
            })
        );

        await expect(reconcile()).resolves.toMatchObject({
            reason: 'lookup_failed',
            rateLimited: false,
        });
    });

    it('leaves a payout with no provider alone while its execute is recent', async () => {
        const { findTransactionByReference, reconcile } = setup(
            { status: 'pending', currentProvider: null },
            {
                reference: REFERENCE,
                executeAttemptedAt: new Date(NOW.getTime() - 60_000).toISOString(),
            }
        );

        await expect(reconcile()).resolves.toMatchObject({ applied: false, reason: 'executing' });
        expect(findTransactionByReference).not.toHaveBeenCalled();
    });

    it('stamps the latest attempt with the Blockradar id when a payout has several', async () => {
        const { store, findTransactionByReference, reconcile } = setup({
            providerAttempts: [
                attempt('2026-11-08T09:00:00.000Z'),
                attempt('2026-11-08T10:00:00.000Z'),
            ],
        });
        findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: REFERENCE,
            status: 'SUCCESS',
        });

        await reconcile();

        const attempts = store.get(TX_ID)!.providerAttempts;
        expect(attempts[0].providerTransactionId).toBeUndefined();
        expect(attempts[1].providerTransactionId).toBe('br-tx-1');
    });
});
