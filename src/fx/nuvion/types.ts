import { Context, Data, Effect } from 'effect';
import { TransactionVerificationResult } from '@/fx/shared/fiat-payout';

export interface INuvionConfig {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly entityId: string;
    readonly accountId: string;
    readonly webhookSecret: string;
}

export class NuvionConfig extends Context.Tag('NuvionConfig')<NuvionConfig, INuvionConfig>() {}

///////////////////////////////////////////////////
// Errors
///////////////////////////////////////////////////
export class NuvionError extends Data.TaggedError('NuvionError')<{
    readonly message: string;
    readonly code?: string;
    readonly context?: unknown;
}> {
    static readonly RETRYABLE_ERROR_CODES = [
        'error_auth_rate_limit_exceeded',
        'error_system_service_unavailable',
        'error_system_timeout',
        'error_transfer_network_unavailable',
        'error_wallet_blockchain_unavailable',
    ] as const;

    static readonly REJECTION_ERROR_CODES = [
        'error_transfer_insufficient_funds',
        'error_auth_credentials_invalid',
        'error_transfer_compliance_rejected',
    ] as const;

    static isRetryable(code?: string): boolean {
        return code ? this.RETRYABLE_ERROR_CODES.includes(code as any) : false;
    }

    static isRejection(code?: string): boolean {
        return code ? this.REJECTION_ERROR_CODES.includes(code as any) : false;
    }
}

///////////////////////////////////////////////////
// Generic API response envelope
///////////////////////////////////////////////////
export interface NuvionApiResponse<T = unknown> {
    success?: boolean;
    status?: string;
    message?: string;
    data?: T;
}

///////////////////////////////////////////////////
// createCounterparty
///////////////////////////////////////////////////
export interface NuvionCounterpartyProfile {
    first_name: string;
    last_name: string;
    relationship: string;
    email: string;
    address: {
        line1: string;
        state_or_province: string;
        city: string;
        postal_code: string;
        country: string;
    };
}

export interface NuvionCreateCounterpartyRequest {
    readonly type: 'individual' | 'business';
    readonly entity_id: string;
    readonly nickname: string;
    readonly profile: NuvionCounterpartyProfile;
}

export interface NuvionCounterparty {
    id: string;
    type: string;
    entity_id: string;
    nickname: string;
    profile: NuvionCounterpartyProfile;
    created_at?: string;
}

///////////////////////////////////////////////////
// addPaymentDetails
///////////////////////////////////////////////////
export interface NuvionAddPaymentDetailsRequest {
    readonly payment_method: 'bank-transfer';
    readonly currency: string; // e.g. 'GBP'
    readonly country: string; // e.g. 'GB'
    readonly account_holder_name: string;
    readonly entity_id: string;
    readonly counterparty_id: string;
    /** UK sort code, 6 digits e.g. "041307" */
    readonly sort_code?: string;
    /** UK account number, 8 digits e.g. "39893645" */
    readonly account_number?: string;
    readonly bank_name?: string;
}

export interface NuvionPaymentDetail {
    id: string;
    payment_method: string;
    currency: string;
    country: string;
    account_holder_name: string;
    counterparty_id: string;
    sort_code?: string;
    account_number?: string;
    bank_name?: string;
    created_at?: string;
}

///////////////////////////////////////////////////
// getFxQuote
///////////////////////////////////////////////////
export interface NuvionGetFxQuoteRequest {
    /** Nuvion's USDC token, always 'USC' */
    readonly from_currency: 'USC';
    readonly to_currency: string; // e.g. 'GBP'
    readonly amount_from: number; // amount in USC (= USDC cents or whole units)
    readonly account_id: string;
    readonly counterparty_id: string;
    readonly payment_detail_id: string;
}

export interface NuvionFxQuote {
    id: string;
    to: string;
    from: string;
    rate: number;
    quote: {
        used_at?: string | null;
        expires_at?: string;
        used_in_payment_id?: string | null;
        valid_for?: number;
        status?: string;
    };
    created?: number;
    updated?: number;
}

///////////////////////////////////////////////////
// initiateTransfer
///////////////////////////////////////////////////
export interface NuvionInitiateTransferRequest {
    readonly account_id: string;
    readonly payment_detail_id: string;
    readonly amount: number;
    /** Always 'USC' (Nuvion's USDC) for cross-currency payouts */
    readonly currency: 'USC';
    readonly narration: string;
    readonly payment_type: 'bank-transfer';
    readonly unique_reference: string;
    readonly counterparty_id: string;
    readonly fx_quote_id: string;
}

export interface NuvionTransfer {
    id: string;
    status: string;
    account_id: string;
    payment_detail_id: string;
    amount: number;
    currency: string;
    narration: string;
    unique_reference: string;
    counterparty_id: string;
    fx_quote_id: string;
    created_at?: string;
}

///////////////////////////////////////////////////
// Resumable-chain state persisted on FiatPayoutTransaction.metadata.nuvion
///////////////////////////////////////////////////
export interface NuvionTransactionMetadata {
    counterpartyId?: string;
    paymentDetailId?: string;
    fxQuoteId?: string;
    fxQuoteExpiresAt?: string;
    fxQuoteAmountTo?: number;
    transferId?: string;
    providerTransactionId?: string;
}

///////////////////////////////////////////////////
// Service interface
///////////////////////////////////////////////////
export interface INuvionPayoutService {
    createCounterparty(
        request: NuvionCreateCounterpartyRequest,
        idempotencyKey: string
    ): Effect.Effect<NuvionApiResponse<NuvionCounterparty>, NuvionError>;

    addPaymentDetails(
        request: NuvionAddPaymentDetailsRequest,
        idempotencyKey: string
    ): Effect.Effect<NuvionApiResponse<NuvionPaymentDetail>, NuvionError>;

    getFxQuote(
        request: NuvionGetFxQuoteRequest,
        idempotencyKey: string
    ): Effect.Effect<NuvionApiResponse<NuvionFxQuote>, NuvionError>;

    initiateTransfer(
        request: NuvionInitiateTransferRequest,
        idempotencyKey: string
    ): Effect.Effect<NuvionApiResponse<NuvionTransfer>, NuvionError>;

    getTransfer(
        providerTransferId: string
    ): Effect.Effect<NuvionApiResponse<NuvionTransfer>, NuvionError>;

    verifyByTransactionId(
        transactionId: string
    ): Effect.Effect<TransactionVerificationResult, NuvionError>;
}
