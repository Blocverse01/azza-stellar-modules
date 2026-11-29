/**
 * Treasury Recon Types — SE-TR-6 / SE-TR-8 / SE-TR-RAIL-3
 *
 * Core type definitions for daily treasury reconciliation.
 * See PRD: docs/incentives/product-spec.md §7 for bridge math.
 */

import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';

/**
 * Cash bucket classification for Lock A bridge.
 * Pane B (fee_income, spread_income, transaction_costs) does NOT enter cash bridge.
 */
export type CashBucket =
    | 'customer_inflows' // Customer money increasing company treasury (onramp deposits)
    | 'customer_outflows' // Customer money decreasing company treasury (withdrawals, payouts, card spends)
    | 'treasury_transfers' // Internal moves between venues (net zero at company level)
    | 'opex_outflows' // Operating expense cash leaving treasury
    | 'other_explained'; // Documented adjustments (refunds, chargebacks)

/**
 * Pane B P&L buckets — management view only, NOT in cash bridge.
 */
export type PaneBBucket = 'fee_income' | 'spread_income' | 'transaction_costs';

/**
 * Product path identifiers for event mapping.
 */
export type ProductPath =
    | 'onramp' // Crypto buy / deposit credited to float
    | 'fiat_payout_safehaven' // SafeHaven NGN payout
    | 'fiat_payout_palmpay' // PalmPay NGN payout
    | 'fiat_payout_other' // Other fiat payout providers
    | 'card_create_and_fund' // Nuvion card creation with initial funding
    | 'card_fund' // Nuvion card top-up
    | 'card_spend' // Nuvion card spend (decreases card float)
    | 'vas_airtime' // VAS airtime purchase
    | 'vas_data' // VAS data purchase
    | 'vas_electricity' // VAS electricity bill payment
    | 'cross_border_payout'; // Cross-border fiat payout

/**
 * How cash flows are recorded — gross vs net of fee.
 */
export type GrossNetTreatment =
    | 'gross_cash_separate_fee' // Cash flow is gross amount; fee recorded separately in Pane B
    | 'net_cash_embedded_fee' // Cash flow is net of fee; fee embedded (not double-counted)
    | 'no_fee'; // Path has no associated fee

/**
 * Event mapping configuration per product path.
 * Documents gross vs net treatment and prevents double-count traps.
 */
export interface EventMappingConfig {
    path: ProductPath;
    cashBucket: CashBucket;
    paneBBuckets: PaneBBucket[];
    grossNetTreatment: GrossNetTreatment;
    description: string;
}

/**
 * Mapped cash impact from a money-moving event.
 */
export interface CashImpact {
    bucket: CashBucket;
    amountNative: number;
    amountUsd: number;
    asset: string;
    eventId: string;
    eventType: string;
    productPath: ProductPath;
    timestamp: Date;
    metadata?: Record<string, unknown>;
}

/**
 * Mapped Pane B line item (P&L only, not in bridge).
 */
export interface PaneBLineItem {
    bucket: PaneBBucket;
    amountUsd: number;
    eventId: string;
    eventType: string;
    productPath: ProductPath;
    timestamp: Date;
}

/**
 * Result of mapping a money-moving event to treasury buckets.
 */
export interface EventMappingResult {
    cashImpacts: CashImpact[];
    paneBItems: PaneBLineItem[];
    warnings: string[];
}

/**
 * Provider session information for dual-rail detection.
 */
export interface ProviderSession {
    providerId: PaymentProcessorId | string;
    sessionId: string;
    status: 'completed' | 'success' | 'failed' | 'pending' | 'processing' | 'verifying';
    amount: number;
    currency: string;
    timestamp: Date;
    rawResponse?: unknown;
}

/**
 * Normalized idempotent key after stripping retry markers.
 */
export interface NormalizedIdempotentKey {
    original: string;
    normalized: string;
    hadDupMarker: boolean;
    hadRetryMarker: boolean;
}

/**
 * Dual-rail detection result.
 */
export interface DualRailDetectionResult {
    detected: boolean;
    idempotentKey: NormalizedIdempotentKey;
    successfulSessions: ProviderSession[];
    reason: string;
    residualUsd: number;
    exceptionType: 'dual_rail_success' | null;
}

/**
 * Exception types for treasury recon.
 */
export type TreasuryExceptionType =
    | 'dual_rail_success' // ≥2 successful provider sessions for same key
    | 'snapshot_fail' // Failed to read venue balance
    | 'snapshot_gap' // Opening ≠ Closing[D-1]
    | 'unmatched_transfer' // Treasury transfer leg past T+N
    | 'orphan_event' // Bot event with no venue delta
    | 'orphan_stuck_create_fund' // Create-and-fund stuck after debit
    | 'missing_cost' // Cost config missing for settled volume
    | 'residual' // Native or USD residual above threshold
    | 'unmatched_provider_payout' // Partner paid; Azza silent past T+1
    | 'unmatched_azza_payout'; // Azza complete; rail silent past T+1

/**
 * Treasury exception record.
 */
export interface TreasuryException {
    id: string;
    reconDate: string; // Lagos day YYYY-MM-DD
    type: TreasuryExceptionType;
    amountNative: number;
    asset: string;
    amountUsd: number;
    venues: string[];
    idempotentKey?: string;
    providerSessionIds?: string[];
    rail?: string;
    linkedEventIds: string[];
    owner?: string;
    status: 'open' | 'investigating' | 'escalated' | 'explained' | 'loss_confirmed' | 'waived';
    financeAck?: boolean;
    receiptLogId?: string;
    resolutionNote?: string;
    resolvedAt?: Date;
    resolvedBy?: string;
    createdAt: Date;
    updatedAt: Date;
}

/**
 * Fiat payout transaction shape for dual-rail detection.
 * Subset of FiatPayoutTransaction from storage schema.
 */
export interface PayoutTransactionForDualRail {
    transactionId: string;
    idempotentKey: string;
    status: string;
    transactionHash: string;
    usdAmount: number;
    localAmount: number;
    localCurrencySymbol: string;
    currentProvider?: string | null;
    providerAttempts: Array<{
        providerId: string;
        providerTransactionId?: string;
        status: string;
        attemptedAt: Date;
        providerResponse?: unknown;
    }>;
    createdAt: Date;
}
