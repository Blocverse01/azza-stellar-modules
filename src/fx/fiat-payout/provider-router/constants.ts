// Provider routing constants
import { ProviderConfig } from '@/fx/fiat-payout/provider-router/types';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';

export const PROVIDER_ROUTING_CONSTANTS = {
    // Health scoring weights (must sum to 1.0)
    HEALTH_WEIGHT: 0.4,
    COST_WEIGHT: 0.25,
    SPEED_WEIGHT: 0.2,
    RELIABILITY_WEIGHT: 0.1,
    CAPACITY_WEIGHT: 0.05,

    // Health score component weights (must sum to 100)
    BASIC_HEALTH_WEIGHT: 30,
    SUCCESS_RATE_WEIGHT: 40,
    CIRCUIT_BREAKER_WEIGHT: 30,

    // Scoring thresholds
    MIN_SUCCESS_RATE: 0.5, // 50%
    MAX_CONSECUTIVE_FAILURES: 5,
    HIGH_CONSECUTIVE_FAILURES: 2,

    // Cost and speed scoring
    MAX_COST_THRESHOLD: 100,
    MAX_PROCESSING_TIME: 86400, // 24 hours in seconds

    // Route selection
    MAX_CONFIDENCE: 95,
    LOW_RELIABILITY_THRESHOLD: 70,
    MIN_FALLBACK_PROVIDERS: 2,

    // Execution parameters
    MAX_ATTEMPTS: 3,
    TIMEOUT_BETWEEN_ATTEMPTS: 5000, // 5 seconds
    TOTAL_MAX_DURATION: 300000, // 5 minutes
    MANUAL_PROCESSING_TIME: 86400, // 24 hours in seconds

    // Score thresholds for reasoning
    EXCELLENT_THRESHOLD: 90,
    POOR_THRESHOLD: 50,
    HIGH_SCORE_THRESHOLD: 80,
    LOW_SCORE_THRESHOLD: 40,
} as const;

// Business rule constants
export const BUSINESS_RULE_CONSTANTS = {
    PALMPAY_SEERBIT_ID: '100033',
} as const;

// YellowCard ZAR: networkIds of banks routed through YellowCard.
// Requests with a bankCode not in this set fall back to MANUAL_ZAR.
export const YELLOWCARD_ZAR_SUPPORTED_NETWORK_IDS = new Set([
    '00000000-0000-4000-8000-000000000107', // Absa Bank
    '00000000-0000-4000-8000-000000000108', // Al Baraka Bank
    '00000000-0000-4000-8000-000000000109', // African Bank
    '00000000-0000-4000-8000-000000000110', // Capitec Bank
    '00000000-0000-4000-8000-000000000111', // Discovery Bank
    '00000000-0000-4000-8000-000000000112', // First National Bank (South Africa)
    '00000000-0000-4000-8000-000000000113', // Investec Bank
    '00000000-0000-4000-8000-000000000114', // Nedbank (South Africa)
    '00000000-0000-4000-8000-000000000115', // Old Mutual (OM Bank)
    '00000000-0000-4000-8000-000000000116', // Standard Bank (South Africa)
    '00000000-0000-4000-8000-000000000117', // Tyme Bank
]);

// Default provider configs
export const DEFAULT_MANUAL_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL,
    name: 'Manual Settlement',
    supportedCountries: ['NG'],
    supportedCurrencies: ['NGN'],
    accountTypes: ['bank'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

export const DEFAULT_MANUAL_ZAR_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_ZAR,
    name: 'Manual Settlement ZAR',
    supportedCountries: ['ZA'],
    supportedCurrencies: ['ZAR'],
    accountTypes: ['bank'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

export const DEFAULT_MANUAL_KES_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_KES,
    name: 'Manual Settlement KES',
    supportedCountries: ['KE'],
    supportedCurrencies: ['KES'],
    accountTypes: ['mobile_money', 'bank'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

export const DEFAULT_MANUAL_GHS_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_GHS,
    name: 'Manual Settlement GHS',
    supportedCountries: ['GH'],
    supportedCurrencies: ['GHS'],
    accountTypes: ['mobile_money'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

/** When BRAILS_GHS is capable, prefer it over HoneyCoin regardless of live health/cost scores. */
export const BRAILS_GHS_PREFERRED_SCORE_BIAS = 10_000;

export const DEFAULT_MANUAL_UGX_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_UGX,
    name: 'Manual Settlement UGX',
    supportedCountries: ['UG'],
    supportedCurrencies: ['UGX'],
    accountTypes: ['mobile_money'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

export const DEFAULT_MANUAL_RWF_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_RWF,
    name: 'Manual Settlement RWF',
    supportedCountries: ['RW'],
    supportedCurrencies: ['RWF'],
    accountTypes: ['mobile_money'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

export const DEFAULT_MANUAL_XOF_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_XOF,
    name: 'Manual Settlement XOF',
    supportedCountries: ['BJ'],
    supportedCurrencies: ['XOF'],
    accountTypes: ['mobile_money'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

export const DEFAULT_MANUAL_GBP_PROVIDER_CONFIG: ProviderConfig = {
    id: PaymentProcessorId.MANUAL_GBP,
    name: 'Manual Settlement GBP',
    supportedCountries: ['GB'],
    supportedCurrencies: ['GBP'],
    accountTypes: ['bank'] as const,
    limits: { maxAmount: Infinity },
    capabilities: {},
    costs: { transactionFee: 0 },
    sla: {
        estimatedProcessingTime: 86400, // 24 hours in seconds
    },
};

// Circuit breaker constants
export const CIRCUIT_BREAKER_CONSTANTS = {
    DEFAULT_FAILURE_THRESHOLD: 5,
    DEFAULT_SUCCESS_THRESHOLD: 3,
    BASE_RETRY_DELAY: 60000, // 1 minute
    MAX_RETRY_DELAY: 1800000, // 30 minutes
    BACKOFF_MULTIPLIER: 2,
} as const;
