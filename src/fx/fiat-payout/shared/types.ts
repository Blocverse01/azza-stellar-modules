import { CountryCode } from 'libphonenumber-js/types';

export enum PaymentProcessorId {
    NOMBA = 'nomba',
    BELL = 'bell',
    SAFEHAVEN = 'safehaven',
    PALMPAY = 'palmpay',
    HONEYCOIN_KES = 'honeycoin_kes',
    HONEYCOIN_GHS = 'honeycoin_ghs',
    HONEYCOIN_UGX = 'honeycoin_ugx',
    HONEYCOIN_RWF = 'honeycoin_rwf',
    YELLOWCARD_NGN = 'yellowcard_ngn',
    YELLOWCARD_ZAR = 'yellowcard_zar',
    MANTECA_ARS = 'manteca_ars',
    MANTECA_BRL = 'manteca_brl',
    MANTECA_PEN = 'manteca_pen',
    MANTECA_BOB = 'manteca_bob',
    MANUAL = 'mp',
    REDBILLER = 'redbiller',
    PAYD_KES = 'payd_kes',
    MANUAL_NG_DOM_USD = 'manual_ng_dom_usd',
    MANUAL_ZAR = 'manual_zar',
    MANUAL_KES = 'manual_kes',
    MANUAL_GHS = 'manual_ghs',
    BRAILS_KES = 'brails_kes',
    BRAILS_UGX = 'brails_ugx',
    BRAILS_RWF = 'brails_rwf',
    BRAILS_ZAR = 'brails_zar',
    BRAILS_GHS = 'brails_ghs',
    MANUAL_UGX = 'manual_ugx',
    MANUAL_RWF = 'manual_rwf',
    HONEYCOIN_XOF = 'honeycoin_xof',
    MANUAL_XOF = 'manual_xof',
    NUVION_GBP = 'nuvion_gbp',
    MANUAL_GBP = 'manual_gbp',
    BLOCKRADAR_USD = 'blockradar_usd',
    BLOCKRADAR_CAD = 'blockradar_cad',
    BLOCKRADAR_GBP = 'blockradar_gbp',
    GLOBALSTACK_KES = 'globalstack_kes',
    GLOBALSTACK_ZAR = 'globalstack_zar',
}

/**
 * Sender information for KYC requirements
 * Maps to UserIdentityInfoLaxed from @/app/User/userSchema.ts
 */
export interface PayoutSender {
    name: string; // Derived from firstName + lastName
    phone: string; // From phoneNumber
    email?: string; // From email (optional)
    country?: string; // From country
    address?: string; // From address (optional)
    dob?: string; // From kycDateOfBirth (optional, format: mm/dd/yyyy)
    idNumber?: string; // From kycDocumentNumber (optional)
    idType?: string; // From kycIdType (optional)
    additionalIdNumber?: string; // From additionalKycIdNumber (optional)
    additionalIdType?: string; // From additionalKycIdType (optional)
    kycStatus?: string; // From kycStatus on UserIdentityInfoLaxed
}

export interface PayoutRequest {
    // Core transaction details
    idempotentKey: string; // Blockchain-based deduplication key
    amount: {
        local: number; // Amount in local currency
        usd: number; // USD equivalent
        token?: number; // Token amount if applicable
    };
    currency: {
        local: string; // e.g., "NGN", "KES", "GHS"
        token?: string; // e.g., "USDT", "USDC"
    };

    // Beneficiary information
    beneficiary: {
        id?: string; // Existing beneficiary ID
        type: 'bank' | 'mobile_money' | 'qr_code';

        // Bank account details (when type === 'bank')
        accountName?: string;
        accountNumber?: string;
        bankName?: string;
        bankCode?: string;

        // Mobile money details (when type === 'mobile_money')
        firstName?: string;
        lastName?: string;
        mobileNumber?: string;
        mobileProviderName?: string; // Mobile money provider
        kesDestination?: 'momo' | 'paybill' | 'till';
        businessNumber?: string;
        accountReference?: string;
        tillNumber?: string;

        // QR code payment details (when type === 'qr_code')
        qrCodeData?: string; // Raw QR code string/data
        lockCode?: string; // Manteca payment lock code
        qrPaymentDestination?: string; // Payment destination (PIX key, phone, etc.)
        qrDescription?: string; // Description from QR

        metadata?: Record<string, unknown>;
    };

    // Sender information for KYC requirements
    sender: PayoutSender;

    // Geographic context
    country: {
        code: CountryCode;
        currencyCode: string;
    };

    // Transaction metadata
    userId: string;
    userWalletAddress?: string;
    hotWalletAddress?: string;

    // Blockchain details (for crypto offramps)
    blockchain?: {
        chainName: string;
        tokenAddress: string;
        txHash: string;
    };

    // Fees and rates
    fees: {
        transactionFeeUsd: number;
        platformFeePercentage: number;
        blockchainNetworkFeeUsd: number;
        blockchainNetworkFeeNative: number;
    };
    conversionRate: number;

    // Processing preferences
    preferences?: {
        urgency: 'standard' | 'priority';
        providerId?: PaymentProcessorId; // Force specific provider
        requireRealTimeStatus?: boolean;
        allowZeroFees?: boolean; // Allow zero transaction fees (for campaigns, promotions, etc.)
    };

    // Agent transaction flag
    isAgentTransaction: boolean;

    // Additional context
    narration?: string;
    notifyUrl?: string;
    metadata?: Record<string, unknown>;
}

// Provider execution result
export interface ProviderExecutionResult {
    status: 'submitted' | 'unresolved' | 'rejected' | 'failed'; // Removed 'completed' - that comes via confirmation
    providerId: PaymentProcessorId;
    merchantReference?: string;
    providerTransactionId?: string;
    responseTimeMs: number; // API response time

    // Confirmation expectations
    expectedConfirmationMethod: 'webhook' | 'poll' | 'manual' | 'immediate';
    estimatedProcessingTimeMs?: number; // Business processing time

    error?: {
        code: string;
        message: string;
        retryable: boolean;
        rawResponse?: unknown; // Full response body from the provider API when available
    };
    costs?: {
        transactionFeeUsd: number;
        processingFeeUsd: number;
        totalCostUsd: number;
        feeStructure: {
            baseFeeLCY?: number;
            percentageFee?: number;
            conversionRateUsed: number;
        };
    };
    providerSettlement?: ProviderSettlementDetails;
}

export interface ProviderSettlementDetails {
    debitSource?: string;
    debitedAmount?: number;
    debitedCurrency?: string;
    fee?: number;
    rate?: number;
    /** Local currency paid out per unit debited (receiverAmount / debitedAmount). */
    effectiveRate?: number;
    providerTransactionId?: string;
}
