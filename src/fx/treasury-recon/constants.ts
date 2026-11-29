/**
 * Treasury Recon Constants — SE-TR-6 / SE-TR-8 / SE-TR-RAIL-3
 *
 * Materiality thresholds, bucket definitions, and configuration.
 * Finance-locked values from PRD §7.2.
 */

import { EventMappingConfig, ProductPath, TreasuryExceptionType } from './types';

/**
 * Materiality thresholds per asset (Finance-locked from PRD §7.2).
 * Pattern flags fire at $0 residual independent of these floors.
 */
export const MATERIALITY_FLOORS: Record<string, number> = {
    USD: 50,
    USDT: 50,
    USDC: 50,
    NGN: 3000,
    cNGN: 3000,
    gas: 10, // USD-normalized
};

/**
 * USD roll-up threshold for management view.
 */
export const USD_ROLLUP_THRESHOLD = 50;

/**
 * Idempotent key markers to strip during normalization.
 * These are retry/duplicate indicators that should not create new economic units.
 */
export const IDEMPOTENT_KEY_STRIP_PATTERNS = [
    /:dup:/g, // Duplicate marker
    /_retry/g, // Retry marker
    /:retry:/g, // Alternative retry marker
    /_dup$/g, // Trailing dup marker
];

/**
 * Provider session success statuses for dual-rail detection.
 */
export const SUCCESS_STATUSES = ['completed', 'complete', 'success', 'successful'] as const;

/**
 * Exception types that fire independent of residual (pattern flags).
 */
export const PATTERN_FLAG_EXCEPTIONS: TreasuryExceptionType[] = [
    'dual_rail_success',
    'snapshot_fail',
    'unmatched_transfer',
    'missing_cost',
    'orphan_stuck_create_fund',
    'unmatched_provider_payout',
    'unmatched_azza_payout',
];

/**
 * Event mapping configurations per product path.
 * Documents gross vs net treatment to prevent double-count traps (PRD §7.4).
 *
 * Critical lock: Pane B (fee_income + spread_income - transaction_costs)
 * does NOT enter the cash bridge.
 */
export const EVENT_MAPPING_CONFIGS: Record<ProductPath, EventMappingConfig> = {
    onramp: {
        path: 'onramp',
        cashBucket: 'customer_inflows',
        paneBBuckets: ['fee_income', 'spread_income'],
        grossNetTreatment: 'gross_cash_separate_fee',
        description:
            'On-ramp deposit: customer pays X (gross), float receives full amount. Fee/spread calculated separately in Pane B from rate difference. Cash = gross deposit credited.',
    },

    fiat_payout_safehaven: {
        path: 'fiat_payout_safehaven',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description:
            'SafeHaven NGN payout: customer receives net amount after fee deduction. Cash outflow = actual NGN disbursed to customer bank. Fee already deducted from crypto debit amount, so fee is NOT additional cash. Pane B fee_income = fee retained. Pane B transaction_costs = SafeHaven rail cost.',
    },

    fiat_payout_palmpay: {
        path: 'fiat_payout_palmpay',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description:
            'PalmPay NGN payout: same as SafeHaven. Cash outflow = NGN disbursed. Fee embedded in crypto debit, not separate cash.',
    },

    fiat_payout_other: {
        path: 'fiat_payout_other',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description:
            'Other fiat payouts (Bell, Honeycoin, YellowCard, etc.): same treatment as SafeHaven/PalmPay.',
    },

    card_create_and_fund: {
        path: 'card_create_and_fund',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income'],
        grossNetTreatment: 'gross_cash_separate_fee',
        description:
            'Card create & fund: user wallet debited for usdFace + fundingFee. Cash outflow = wallet debit amount (goes to treasury then Nuvion). Card creation fee retained as fee_income. Funding fee (1% USDC/USDT) also fee_income.',
    },

    card_fund: {
        path: 'card_fund',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income'],
        grossNetTreatment: 'gross_cash_separate_fee',
        description:
            'Card top-up: user wallet debited for faceUsd + fundingFee. Cash outflow = wallet debit. Funding fee retained as fee_income.',
    },

    card_spend: {
        path: 'card_spend',
        cashBucket: 'customer_outflows',
        paneBBuckets: [],
        grossNetTreatment: 'no_fee',
        description:
            'Card spend: reduces card float held at Nuvion. Cash outflow from Nuvion program account. No Azza fee on spend (Nuvion handles interchange).',
    },

    vas_airtime: {
        path: 'vas_airtime',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description:
            'VAS airtime: user pays crypto, we pay telco. Cash outflow = airtime amount paid to telco. Fee embedded in conversion rate.',
    },

    vas_data: {
        path: 'vas_data',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description: 'VAS data: same as airtime.',
    },

    vas_electricity: {
        path: 'vas_electricity',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description: 'VAS electricity: same as airtime.',
    },

    cross_border_payout: {
        path: 'cross_border_payout',
        cashBucket: 'customer_outflows',
        paneBBuckets: ['fee_income', 'spread_income', 'transaction_costs'],
        grossNetTreatment: 'net_cash_embedded_fee',
        description:
            'Cross-border payout: user sends crypto, recipient gets local fiat. Cash outflow = local fiat disbursed. Fee and FX spread embedded in rate.',
    },
};

/**
 * Feature flag key for treasury recon (dogfood / not official go-live).
 */
export const FEATURE_FLAG_TREASURY_RECON = 'TREASURY_RECON_ENABLED';

/**
 * Minimum number of successful sessions to trigger dual-rail detection.
 */
export const DUAL_RAIL_MIN_SUCCESS_SESSIONS = 2;

/** SafeHaven Wave A1 lookback / promote after T+1 (Finance-locked). */
export const FIAT_RAIL_T_PLUS_N_DAYS = 1;
