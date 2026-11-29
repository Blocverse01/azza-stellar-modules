import { Effect } from 'effect';
import { formatNumberAsCurrency, prettifyNumber } from '@/resources/utils/currency';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import type { FiatPayoutTransaction } from '@/fx/fiat-payout/storage/types';
import type { TransactionVerificationResult } from '@/fx/shared/fiat-payout';
import type { IProviderWithVerification } from '@/fx/fiat-payout/verification/TransactionVerificationService';
import type {
    IWebhookProcessor,
    ProviderConfirmation,
} from '@/fx/fiat-payout/provider-confirmation/types';
import { methodTitle, type PayoutPaymentMethodType } from './paymentMethods';
import {
    BLOCKRADAR_FIAT_CORRIDORS,
    isBlockradarPayoutProvider,
    mapBlockradarFiatStatus,
    referenceForPayout,
    type BlockradarFiatClient,
    type BlockradarFiatCurrency,
} from './payout';
import { maskAccountNumber } from './payoutForm';
import { formatWatDateTime } from './review';

export { isBlockradarPayoutProvider };

type Lookups = Pick<BlockradarFiatClient, 'findTransactionByReference' | 'getTransaction'>;

const currencyForProvider = (provider: string | null | undefined): BlockradarFiatCurrency => {
    if (provider === PaymentProcessorId.BLOCKRADAR_GBP) return 'GBP';
    if (provider === PaymentProcessorId.BLOCKRADAR_CAD) return 'CAD';
    return 'USD';
};

const routeForTransaction = (transaction: FiatPayoutTransaction): string => {
    const stored = (
        transaction.metadata?.blockradarFiat as { paymentMethodType?: string } | undefined
    )?.paymentMethodType;
    const currency = currencyForProvider(transaction.currentProvider);
    if (stored === 'BankAch' || stored === 'BankFedwire' || stored === 'BankLocal') {
        return methodTitle(stored as PayoutPaymentMethodType, currency);
    }
    return methodTitle(BLOCKRADAR_FIAT_CORRIDORS[currency].paymentMethodType, currency);
};

const maskedRecipient = (transaction: FiatPayoutTransaction): string => {
    const account = transaction.destination.accountNumber ?? '';
    const name = transaction.destination.accountName || 'the recipient';
    return account ? `${name}, ${maskAccountNumber(account)}` : name;
};

export const maskDestinationAccount = (accountNumber: string | undefined): string =>
    accountNumber ? maskAccountNumber(accountNumber) : '';

const payoutLabel = (currency: BlockradarFiatCurrency) =>
    currency === 'GBP' ? 'UK bank' : currency === 'CAD' ? 'CAD bank' : 'US bank';

export const blockradarSuccessReceipt = (transaction: FiatPayoutTransaction): string => {
    const currency = currencyForProvider(transaction.currentProvider);
    return [
        `✅ Your ${payoutLabel(currency)} payout is complete.`,
        `Amount: ${formatNumberAsCurrency(transaction.localAmount, currency)}`,
        `Recipient: ${maskedRecipient(transaction)}`,
        `Route: ${routeForTransaction(transaction)}`,
        `Reference: ${referenceForPayout(transaction.transactionId)}`,
        `Time: ${formatWatDateTime(transaction.updatedAt ?? transaction.createdAt)}`,
    ].join('\n');
};

export const blockradarFailureCopy = (transaction: FiatPayoutTransaction): string => {
    const currency = currencyForProvider(transaction.currentProvider);
    return [
        `❌ Your ${payoutLabel(currency)} payout failed.`,
        `Amount: ${prettifyNumber(transaction.tokenAmount, 2)} ${transaction.tokenSymbol} → ${formatNumberAsCurrency(transaction.localAmount, currency)}`,
        `Recipient: ${maskedRecipient(transaction)}`,
        `Route: ${routeForTransaction(transaction)}`,
        `Reference: ${referenceForPayout(transaction.transactionId)}`,
        'Your balance is being refunded.',
    ].join('\n');
};

export const enqueueBlockradarPayoutRefund = async (
    transaction: FiatPayoutTransaction
): Promise<void> => {
    if (!isBlockradarPayoutProvider(transaction.currentProvider)) return;
    if (
        (transaction.metadata as { blockradarRefundQueued?: boolean } | undefined)
            ?.blockradarRefundQueued
    ) {
        return;
    }
    const { addCryptoPayoutJobToQueue } = await import('@/app/crypto-payouts-v2/utils');
    await addCryptoPayoutJobToQueue({
        transactionId: transaction.transactionId,
        transactionType: 'offramp-fiat-payout-refund',
    });
};

// "Not found" is only reported when we hold no Blockradar id: verification resets such payouts to pending.
export const makeBlockradarFiatVerifier = (
    client: Lookups,
    readKnownId: (transactionId: string) => Promise<string | undefined> = async () => undefined
): IProviderWithVerification => ({
    verifyByTransactionId: (transactionId) =>
        Effect.tryPromise({
            try: async (): Promise<TransactionVerificationResult> => {
                let transaction: Awaited<ReturnType<Lookups['getTransaction']>> | null = null;
                let lookupError: unknown;
                try {
                    transaction = await client.findTransactionByReference(
                        referenceForPayout(transactionId)
                    );
                } catch (error) {
                    lookupError = error;
                }
                if (!transaction) {
                    const knownId = await readKnownId(transactionId);
                    if (knownId) transaction = await client.getTransaction(knownId);
                    else if (lookupError) throw lookupError;
                }
                if (!transaction) return { exists: false };
                return {
                    exists: true,
                    providerTransactionId: transaction.id,
                    status: mapBlockradarFiatStatus(transaction),
                    providerMessage: transaction.processingReason ?? transaction.status,
                };
            },
            catch: (error) => error,
        }),
});

// The route has already checked Blockradar's signature; the status is still re-read from the API, never taken from the body.
export const makeBlockradarFiatWebhookProcessor = (client: Lookups): IWebhookProcessor => ({
    validateWebhook: () => Effect.succeed(true),
    parseWebhook: (payload) =>
        Effect.tryPromise({
            try: async (): Promise<ProviderConfirmation | null> => {
                const blockradarTransactionId = payload.data.blockradarTransactionId;
                if (typeof blockradarTransactionId !== 'string') return null;

                const transaction = await client.getTransaction(blockradarTransactionId);
                if (transaction.reference !== referenceForPayout(payload.transactionId)) {
                    return null;
                }
                return {
                    providerId: payload.providerId,
                    providerTransactionId: transaction.id,
                    status: mapBlockradarFiatStatus(transaction),
                    confirmedAt: new Date(),
                    confirmationMethod: 'webhook',
                    eventType: String(payload.data.event ?? ''),
                    providerMessage: transaction.processingReason ?? transaction.status,
                };
            },
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
});
