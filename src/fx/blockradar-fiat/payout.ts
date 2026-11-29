import { Context } from 'effect';
import { z } from 'zod';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import type { BlockradarFiatWithdrawClient } from './BlockradarFiatWithdrawClient';
import type { FiatTransaction } from './schema';

export {
    BENEFICIARY_LOCKED_QUOTE_KEY,
    BENEFICIARY_NEEDS_FLOAT_TOPUP_KEY,
    BENEFICIARY_PAYMENT_METHOD_DATA_KEY,
    BENEFICIARY_PAYMENT_METHOD_TYPE_KEY,
    isBlockradarPayoutProvider,
} from './provider';

const REFERENCE_PREFIX = 'azza-brf-';

// One reference per payout transaction, so a re-run finds the earlier execute instead of paying twice.
export const referenceForPayout = (transactionId: string): string =>
    `${REFERENCE_PREFIX}${transactionId}`;

export const transactionIdFromReference = (reference: string | null | undefined): string | null =>
    reference?.startsWith(REFERENCE_PREFIX) && reference.length > REFERENCE_PREFIX.length
        ? reference.slice(REFERENCE_PREFIX.length)
        : null;

export const BLOCKRADAR_FIAT_CORRIDORS = {
    USD: {
        currency: 'USD',
        country: 'US',
        providerId: PaymentProcessorId.BLOCKRADAR_USD,
        paymentMethodType: 'BankAch',
    },
    CAD: {
        currency: 'CAD',
        country: 'CA',
        providerId: PaymentProcessorId.BLOCKRADAR_CAD,
        paymentMethodType: 'BankLocal',
    },
    GBP: {
        currency: 'GBP',
        country: 'GB',
        providerId: PaymentProcessorId.BLOCKRADAR_GBP,
        paymentMethodType: 'BankLocal',
    },
} as const;

export type BlockradarFiatCurrency = keyof typeof BLOCKRADAR_FIAT_CORRIDORS;

export const corridorFor = (currency: string | null | undefined) =>
    BLOCKRADAR_FIAT_CORRIDORS[(currency ?? '').toUpperCase() as BlockradarFiatCurrency] ?? null;

const FAILED_STATUSES = new Set(['FAILED', 'CANCELLED', 'CANCELED', 'REJECTED', 'REVERSED']);

// Only the transaction `status` is terminal. `processingStatus` describes sub-steps (it reads SUCCESS while
// still in flight), and treating its FAILED as final could refund a payout Blockradar then completes.
export const mapBlockradarFiatStatus = (
    transaction: Pick<FiatTransaction, 'status' | 'processingStatus'>
): 'processing' | 'complete' | 'failed' => {
    const status = transaction.status.toUpperCase();
    if (FAILED_STATUSES.has(status)) return 'failed';
    // SUCCESS alongside a failed sub-step is contradictory: keep checking rather than confirm either way.
    if (status === 'SUCCESS') {
        return FAILED_STATUSES.has((transaction.processingStatus ?? '').toUpperCase())
            ? 'processing'
            : 'complete';
    }
    return 'processing';
};

// Built by the payout flow from Blockradar's requirements schema and stored on the beneficiary.
export const blockradarPaymentMethodDataSchema = z
    .object({
        AccountHolderName: z.record(z.string(), z.unknown()),
        AccountHolderAddress: z.record(z.string(), z.unknown()).optional(),
        BankDetails: z.record(z.string(), z.unknown()),
        PaymentPurpose: z.string().min(1),
    })
    .catchall(z.unknown());

export const lockedQuoteSchema = z.object({
    sessionId: z.string().min(1),
    sessionExpiresAt: z.string().nullable().optional(),
    paymentMethod: z.string().min(1),
    resolvedPaymentMethod: z.record(z.string(), z.unknown()).optional(),
    debitAmount: z.string().optional(),
    rate: z.string().optional(),
});

export type LockedBlockradarQuote = z.infer<typeof lockedQuoteSchema>;

export type BlockradarFiatClient = Pick<
    BlockradarFiatWithdrawClient,
    | 'getAssetId'
    | 'getRate'
    | 'getPaymentMethods'
    | 'getPaymentMethodRequirements'
    | 'resolvePaymentMethod'
    | 'getQuote'
    | 'execute'
    | 'getTransaction'
    | 'findTransactionByReference'
>;

export class BlockradarFiatDeps extends Context.Tag('BlockradarFiatDeps')<
    BlockradarFiatDeps,
    {
        readonly client: BlockradarFiatClient;
        readonly getCustomerId: (userId: string) => Promise<string | null>;
        readonly isKycApproved: (userId: string) => Promise<boolean>;
        // Appends one "not found by reference" observation and returns all recent ones (ISO timestamps).
        readonly recordNotFound: (transactionId: string, at: Date) => Promise<string[]>;
        readonly clearNotFound: (transactionId: string) => Promise<void>;
    }
>() {}

export const PAYOUT_ASSET_SYMBOL = 'USDC';

// Blockradar's payout provider rejects ISO 3166-2 (`US-NJ`); send the bare subdivision (`NJ`).
export const bareSubdivisionCode = (value: string): string => value.replace(/^[A-Z]{2}-/, '');

export const withBareAddressState = (data: Record<string, unknown>): Record<string, unknown> => {
    const address = data.AccountHolderAddress;
    if (!address || typeof address !== 'object' || Array.isArray(address)) return data;
    const state = (address as { State?: unknown }).State;
    if (typeof state !== 'string') return data;
    const State = bareSubdivisionCode(state);
    if (State === state) return data;
    return { ...data, AccountHolderAddress: { ...address, State } };
};

export type PayoutSessionLock =
    | {
          kind: 'ready_for_quote';
          rate: Awaited<ReturnType<BlockradarFiatClient['getRate']>>;
          method: Awaited<
              ReturnType<BlockradarFiatClient['getPaymentMethods']>
          >['paymentMethods'][number];
          payment: Parameters<BlockradarFiatClient['getQuote']>[0];
      }
    | { kind: 'method_unavailable' }
    | { kind: 'requires_action' };

export type PreparedPayout =
    | {
          kind: 'ready';
          rate: Awaited<ReturnType<BlockradarFiatClient['getRate']>>;
          method: Awaited<
              ReturnType<BlockradarFiatClient['getPaymentMethods']>
          >['paymentMethods'][number];
          payment: Parameters<BlockradarFiatClient['getQuote']>[0];
          quote: Awaited<ReturnType<BlockradarFiatClient['getQuote']>>;
      }
    | { kind: 'method_unavailable' }
    | { kind: 'requires_action' };

type PreparePayoutParams = {
    customerId: string;
    currency: BlockradarFiatCurrency;
    amount: string;
    amountSide: 'source' | 'target';
    paymentMethodData: Record<string, unknown>;
    paymentMethodType?: string;
};

// Rate → payment method → resolution. Side-effect free. Throws BlockradarFiatApiError.
export async function lockPayoutSession(
    client: BlockradarFiatClient,
    params: PreparePayoutParams
): Promise<PayoutSessionLock> {
    const paymentMethodType =
        params.paymentMethodType ?? BLOCKRADAR_FIAT_CORRIDORS[params.currency].paymentMethodType;
    const assetId = await client.getAssetId(PAYOUT_ASSET_SYMBOL);
    const rate = await client.getRate({
        assetId,
        currency: params.currency,
        amount: params.amount,
        amountSide: params.amountSide,
        customerId: params.customerId,
    });
    const methods = await client.getPaymentMethods(rate.sessionId);
    const method = methods.paymentMethods.find(
        (candidate) => candidate.paymentMethodType === paymentMethodType
    );
    if (!method) return { kind: 'method_unavailable' };

    const base = {
        sessionId: rate.sessionId,
        paymentMethod: method.id,
        paymentMethodData: withBareAddressState(params.paymentMethodData),
    };
    const resolution = method.supportsPaymentMethodResolution
        ? await client.resolvePaymentMethod(base)
        : undefined;
    if (resolution?.status === 'requires_action') return { kind: 'requires_action' };

    const payment = resolution ? { ...base, resolvedPaymentMethod: resolution } : base;
    return { kind: 'ready_for_quote', rate, method, payment };
}

// Rate → payment method → resolution → quote, all side-effect free. Throws BlockradarFiatApiError.
export async function preparePayout(
    client: BlockradarFiatClient,
    params: PreparePayoutParams
): Promise<PreparedPayout> {
    const locked = await lockPayoutSession(client, params);
    if (locked.kind !== 'ready_for_quote') return locked;
    const quote = await client.getQuote(locked.payment);
    return {
        kind: 'ready',
        rate: locked.rate,
        method: locked.method,
        payment: locked.payment,
        quote,
    };
}

const quotedDeductions = (quote: PreparedPayout & { kind: 'ready' }): number =>
    (quote.quote.deductions ?? []).reduce(
        (sum, deduction) => sum + Number(deduction.amount ?? 0),
        0
    );

// What the recipient receives: the quoted fiat minus Blockradar's beneficiary deductions.
export const quotedReceiveAmount = (quote: PreparedPayout & { kind: 'ready' }): number =>
    Number(quote.quote.amountFiat ?? 0) - quotedDeductions(quote);

export const quotedPartnerFee = (quote: PreparedPayout & { kind: 'ready' }): number =>
    quotedDeductions(quote);

export const lockedQuoteFromPrepared = (
    prepared: PreparedPayout & { kind: 'ready' }
): LockedBlockradarQuote => ({
    sessionId: prepared.payment.sessionId,
    sessionExpiresAt: prepared.rate.sessionExpiresAt,
    paymentMethod: prepared.payment.paymentMethod,
    resolvedPaymentMethod: prepared.payment.resolvedPaymentMethod,
    debitAmount: prepared.quote.debitAmount,
    rate: prepared.rate.rate,
});
