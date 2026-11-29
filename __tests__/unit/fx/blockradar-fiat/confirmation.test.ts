jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: { NODE_ENV: 'test', LOG_TAIL_SOURCE_TOKEN: 'test-token' },
}));
jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    logSync: jest.fn(),
    getLogger: jest.fn(),
}));
jest.mock('@/db/drizzle', () => ({ db: {} }));
jest.mock('@/resources/utils/currency', () => ({
    formatNumberAsCurrency: (amount: number, currency: string) =>
        currency === 'CAD'
            ? `CA$${amount.toFixed(2)}`
            : currency === 'GBP'
              ? `£${amount.toFixed(2)}`
              : `$${amount.toFixed(2)}`,
    prettifyNumber: (amount: number) => String(amount),
}));
const addCryptoPayoutJobToQueue = jest.fn(async (..._args: unknown[]) => ({}));
jest.mock('@/app/crypto-payouts-v2/utils', () => ({
    addCryptoPayoutJobToQueue: (...args: unknown[]) => addCryptoPayoutJobToQueue(...args),
}));

import { Effect } from 'effect';
import {
    blockradarFailureCopy,
    blockradarSuccessReceipt,
    enqueueBlockradarPayoutRefund,
    makeBlockradarFiatVerifier,
    makeBlockradarFiatWebhookProcessor,
    maskDestinationAccount,
} from '@/fx/blockradar-fiat/confirmation';
import {
    corridorFor,
    mapBlockradarFiatStatus,
    referenceForPayout,
    transactionIdFromReference,
} from '@/fx/blockradar-fiat/payout';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import {
    createDestination,
    createFiatPayoutTransaction,
} from '../../../helpers/fiat-payout-factories';

const lookups = () => ({
    findTransactionByReference: jest.fn(),
    getTransaction: jest.fn(),
});

describe('payout helpers', () => {
    it('round-trips a payout reference and ignores foreign ones', () => {
        expect(transactionIdFromReference(referenceForPayout('tx-1'))).toBe('tx-1');
        expect(transactionIdFromReference('naira-offramp-123')).toBeNull();
        expect(transactionIdFromReference('azza-brf-')).toBeNull();
        expect(transactionIdFromReference(null)).toBeNull();
    });

    it('maps currencies to providers and payment methods', () => {
        expect(corridorFor('usd')).toEqual({
            currency: 'USD',
            country: 'US',
            providerId: PaymentProcessorId.BLOCKRADAR_USD,
            paymentMethodType: 'BankAch',
        });
        expect(corridorFor('CAD')?.providerId).toBe(PaymentProcessorId.BLOCKRADAR_CAD);
        expect(corridorFor('GBP')?.providerId).toBe(PaymentProcessorId.BLOCKRADAR_GBP);
        expect(corridorFor('GBP')?.paymentMethodType).toBe('BankLocal');
        expect(corridorFor('EUR')).toBeNull();
    });

    it.each([
        [{ status: 'SUCCESS', processingStatus: 'SUCCESS' }, 'complete'],
        [{ status: 'PROCESSING', processingStatus: 'SUCCESS' }, 'processing'],
        [{ status: 'PENDING', processingStatus: 'PENDING' }, 'processing'],
        [{ status: 'FAILED', processingStatus: null }, 'failed'],
        [{ status: 'SUCCESS', processingStatus: 'FAILED' }, 'processing'],
        [{ status: 'PENDING', processingStatus: 'FAILED' }, 'processing'],
        [{ status: 'CANCELLED' }, 'failed'],
    ])('maps %j to %s', (transaction, expected) => {
        expect(mapBlockradarFiatStatus(transaction as never)).toBe(expected);
    });
});

describe('makeBlockradarFiatVerifier', () => {
    it('reports a payout Blockradar never received as not existing', async () => {
        const client = lookups();
        client.findTransactionByReference.mockResolvedValue(null);

        const result = await Effect.runPromise(
            makeBlockradarFiatVerifier(client).verifyByTransactionId('tx-1')
        );

        expect(client.findTransactionByReference).toHaveBeenCalledWith('azza-brf-tx-1');
        expect(result).toEqual({ exists: false });
    });

    it('reports the found payout and its status', async () => {
        const client = lookups();
        client.findTransactionByReference.mockResolvedValue({
            id: 'br-tx-1',
            reference: 'azza-brf-tx-1',
            status: 'SUCCESS',
            processingStatus: 'SUCCESS',
        });

        await expect(
            Effect.runPromise(makeBlockradarFiatVerifier(client).verifyByTransactionId('tx-1'))
        ).resolves.toEqual({
            exists: true,
            providerTransactionId: 'br-tx-1',
            status: 'complete',
            providerMessage: 'SUCCESS',
        });
    });

    it('uses the known Blockradar id instead of reporting a payout as missing', async () => {
        const client = lookups();
        client.findTransactionByReference.mockResolvedValue(null);
        client.getTransaction.mockResolvedValue({
            id: 'br-tx-9',
            reference: 'azza-brf-tx-1',
            status: 'PENDING',
        });

        await expect(
            Effect.runPromise(
                makeBlockradarFiatVerifier(client, async () => 'br-tx-9').verifyByTransactionId(
                    'tx-1'
                )
            )
        ).resolves.toMatchObject({
            exists: true,
            providerTransactionId: 'br-tx-9',
            status: 'processing',
        });
    });

    it.each([
        ['the reference lookup misses and the id cannot be read', null, new Error('down')],
        ['both the reference lookup and the id read fail', new Error('down'), new Error('down')],
    ])('never reports missing when %s', async (_label, lookupError, readError) => {
        const client = lookups();
        if (lookupError) client.findTransactionByReference.mockRejectedValue(lookupError);
        else client.findTransactionByReference.mockResolvedValue(null);
        client.getTransaction.mockRejectedValue(readError);

        await expect(
            Effect.runPromise(
                makeBlockradarFiatVerifier(client, async () => 'br-tx-9').verifyByTransactionId(
                    'tx-1'
                )
            )
        ).rejects.toBeDefined();
    });

    it('fails rather than guessing when the lookup fails', async () => {
        const client = lookups();
        client.findTransactionByReference.mockRejectedValue(new Error('down'));

        await expect(
            Effect.runPromise(makeBlockradarFiatVerifier(client).verifyByTransactionId('tx-1'))
        ).rejects.toBeDefined();
    });
});

describe('makeBlockradarFiatWebhookProcessor', () => {
    const payload = (data: Record<string, unknown>) => ({
        providerId: PaymentProcessorId.BLOCKRADAR_USD,
        transactionId: 'tx-1',
        status: 'offramp.success',
        timestamp: '2026-11-08T00:00:00.000Z',
        data,
    });

    it('confirms from the live transaction, not the event', async () => {
        const client = lookups();
        client.getTransaction.mockResolvedValue({
            id: 'br-tx-1',
            reference: 'azza-brf-tx-1',
            status: 'PROCESSING',
            processingStatus: 'SUCCESS',
            toCurrency: 'USD',
        });

        const confirmation = await Effect.runPromise(
            makeBlockradarFiatWebhookProcessor(client).parseWebhook(
                payload({ blockradarTransactionId: 'br-tx-1', event: 'offramp.success' })
            )
        );

        expect(client.getTransaction).toHaveBeenCalledWith('br-tx-1');
        expect(confirmation).toMatchObject({
            providerId: PaymentProcessorId.BLOCKRADAR_USD,
            providerTransactionId: 'br-tx-1',
            status: 'processing',
            confirmationMethod: 'webhook',
        });
    });

    it('ignores a transaction whose reference belongs to another payout', async () => {
        const client = lookups();
        client.getTransaction.mockResolvedValue({
            id: 'br-tx-2',
            reference: 'azza-brf-tx-2',
            status: 'SUCCESS',
        });

        await expect(
            Effect.runPromise(
                makeBlockradarFiatWebhookProcessor(client).parseWebhook(
                    payload({ blockradarTransactionId: 'br-tx-2' })
                )
            )
        ).resolves.toBeNull();
    });

    it('needs the Blockradar transaction id', async () => {
        const client = lookups();

        await expect(
            Effect.runPromise(makeBlockradarFiatWebhookProcessor(client).parseWebhook(payload({})))
        ).resolves.toBeNull();
        expect(client.getTransaction).not.toHaveBeenCalled();
    });
});

const transaction = createFiatPayoutTransaction({
    transactionId: 'tx-brf-1',
    currentProvider: PaymentProcessorId.BLOCKRADAR_USD,
    localAmount: 94.59,
    localCurrencySymbol: 'USD',
    tokenAmount: 100,
    tokenSymbol: 'USDC',
    destination: createDestination({
        accountName: 'Ada Obi',
        accountNumber: '000123456789',
        country: 'US',
        networkName: 'ACH',
    }),
    updatedAt: new Date('2026-11-18T10:00:00.000Z'),
    createdAt: new Date('2026-11-18T09:50:00.000Z'),
});

describe('Blockradar receipts', () => {
    it('masks the account number on success and failure copy', () => {
        const success = blockradarSuccessReceipt(transaction);
        const failure = blockradarFailureCopy(transaction);

        expect(success).toContain('Amount: $94.59');
        expect(success).toContain('Recipient: Ada Obi, •••• 6789');
        expect(success).toContain('Route: ACH');
        expect(success).toContain('Reference: azza-brf-tx-brf-1');
        expect(success).toContain('WAT');
        expect(failure).toContain('Your balance is being refunded.');
        expect(failure).not.toContain('auto-retry');
        expect(success).not.toContain('000123456789');
        expect(failure).not.toContain('000123456789');
        expect(maskDestinationAccount('000123456789')).toBe('•••• 6789');
        expect(success).toContain('Your US bank payout is complete.');
    });

    it('labels a GBP payout as a UK bank cashout', () => {
        const gbp = createFiatPayoutTransaction({
            ...transaction,
            currentProvider: PaymentProcessorId.BLOCKRADAR_GBP,
            localCurrencySymbol: 'GBP',
        });
        const success = blockradarSuccessReceipt(gbp);
        expect(success).toContain('Your UK bank payout is complete.');
        expect(success).toContain('Route: UK bank');
        expect(success).toContain('Amount: £94.59');
    });
});

describe('enqueueBlockradarPayoutRefund', () => {
    beforeEach(() => {
        addCryptoPayoutJobToQueue.mockClear();
    });

    it('queues an offramp fiat payout refund for the transaction', async () => {
        await enqueueBlockradarPayoutRefund(transaction);

        expect(addCryptoPayoutJobToQueue).toHaveBeenCalledWith({
            transactionId: 'tx-brf-1',
            transactionType: 'offramp-fiat-payout-refund',
        });
    });

    it('does not queue twice once the lifecycle has marked the refund', async () => {
        await enqueueBlockradarPayoutRefund({
            ...transaction,
            metadata: { blockradarRefundQueued: true },
        });

        expect(addCryptoPayoutJobToQueue).not.toHaveBeenCalled();
    });

    it('ignores non-Blockradar providers', async () => {
        await enqueueBlockradarPayoutRefund({
            ...transaction,
            currentProvider: PaymentProcessorId.YELLOWCARD_NGN,
        });

        expect(addCryptoPayoutJobToQueue).not.toHaveBeenCalled();
    });
});
