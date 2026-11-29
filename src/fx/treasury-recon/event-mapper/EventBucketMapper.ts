/**
 * Event Bucket Mapper — SE-TR-6
 *
 * Maps money-moving events to cash buckets (Lock A bridge) vs fee/spread (Pane B).
 * Enforces mutually exclusive bucket assignment to prevent double-count traps (PRD §7.4).
 */

import { Effect } from 'effect';
import {
    CashBucket,
    CashImpact,
    EventMappingResult,
    PaneBBucket,
    PaneBLineItem,
    ProductPath,
    PayoutTransactionForDualRail,
} from '../types';
import { EVENT_MAPPING_CONFIGS } from '../constants';

/**
 * Double-count trap detection result.
 */
export interface DoubleCountTrapCheck {
    hasTrap: boolean;
    trapType?: 'fee_as_extra_cash' | 'spread_as_cash' | 'metrics_in_bridge' | 'pane_b_in_bridge';
    description?: string;
}

/**
 * Detect double-count traps in mapped event (PRD §7.4).
 *
 * Bans:
 * - Fee on deposit AND fee_income from same event into cash + P&L as if cash
 * - Embedded spread inside flow AND spread_income as cash
 * - Metrics Fees Earned into bridge
 * - fee_income / spread_income / transaction_costs in bridge
 */
export const detectDoubleCountTrap = (
    cashImpacts: CashImpact[],
    paneBItems: PaneBLineItem[],
    grossNetTreatment: 'gross_cash_separate_fee' | 'net_cash_embedded_fee' | 'no_fee'
): DoubleCountTrapCheck => {
    const cashEventIds = new Set(cashImpacts.map((c) => c.eventId));
    const paneBEventIds = new Set(paneBItems.map((p) => p.eventId));

    const overlappingEvents = [...cashEventIds].filter((id) => paneBEventIds.has(id));

    if (overlappingEvents.length === 0) {
        return { hasTrap: false };
    }

    for (const eventId of overlappingEvents) {
        const cashForEvent = cashImpacts.filter((c) => c.eventId === eventId);
        const paneBForEvent = paneBItems.filter((p) => p.eventId === eventId);

        const hasFeeIncome = paneBForEvent.some((p) => p.bucket === 'fee_income');
        const hasSpreadIncome = paneBForEvent.some((p) => p.bucket === 'spread_income');

        if (grossNetTreatment === 'net_cash_embedded_fee') {
            if (hasFeeIncome && cashForEvent.some((c) => c.bucket === 'customer_inflows')) {
                return {
                    hasTrap: true,
                    trapType: 'fee_as_extra_cash',
                    description: `Event ${eventId}: net cash treatment but fee_income would double-count if added as cash inflow`,
                };
            }
        }

        if (grossNetTreatment === 'gross_cash_separate_fee') {
            const totalCashUsd = cashForEvent.reduce((sum, c) => sum + c.amountUsd, 0);
            const totalFeeUsd = paneBForEvent
                .filter((p) => p.bucket === 'fee_income')
                .reduce((sum, p) => sum + p.amountUsd, 0);

            if (
                hasFeeIncome &&
                cashForEvent.some((c) => c.metadata?.includesFee === true) &&
                totalFeeUsd > 0
            ) {
                return {
                    hasTrap: true,
                    trapType: 'fee_as_extra_cash',
                    description: `Event ${eventId}: gross cash already includes fee, cannot add fee_income as additional cash`,
                };
            }
        }

        if (hasSpreadIncome && cashForEvent.some((c) => c.metadata?.includesSpread === true)) {
            return {
                hasTrap: true,
                trapType: 'spread_as_cash',
                description: `Event ${eventId}: spread already embedded in cash flow, spread_income would double-count`,
            };
        }
    }

    return { hasTrap: false };
};

/**
 * Validate that Pane B items are NOT in cash bridge buckets.
 */
export const validatePaneBNotInBridge = (paneBItems: PaneBLineItem[]): string[] => {
    const warnings: string[] = [];

    for (const item of paneBItems) {
        if (
            item.bucket === 'fee_income' ||
            item.bucket === 'spread_income' ||
            item.bucket === 'transaction_costs'
        ) {
            continue;
        }

        warnings.push(
            `Pane B item ${item.eventId} has invalid bucket ${item.bucket} - must be fee_income, spread_income, or transaction_costs`
        );
    }

    return warnings;
};

/**
 * Map a fiat payout transaction to treasury buckets.
 */
export const mapFiatPayoutToBuckets = (
    tx: PayoutTransactionForDualRail,
    productPath: ProductPath
): EventMappingResult => {
    const config = EVENT_MAPPING_CONFIGS[productPath];
    const warnings: string[] = [];

    const cashImpacts: CashImpact[] = [];
    const paneBItems: PaneBLineItem[] = [];

    if (tx.status === 'complete') {
        cashImpacts.push({
            bucket: config.cashBucket,
            amountNative: tx.localAmount,
            amountUsd: tx.usdAmount,
            asset: tx.localCurrencySymbol,
            eventId: tx.transactionId,
            eventType: 'fiat_payout',
            productPath,
            timestamp: tx.createdAt,
            metadata: {
                idempotentKey: tx.idempotentKey,
                provider: tx.currentProvider,
                transactionHash: tx.transactionHash,
            },
        });

        const platformFeeUsd = (tx as any).financials?.platformRevenue?.platformFeeUsd;
        if (platformFeeUsd && platformFeeUsd > 0) {
            paneBItems.push({
                bucket: 'fee_income',
                amountUsd: platformFeeUsd,
                eventId: tx.transactionId,
                eventType: 'fiat_payout',
                productPath,
                timestamp: tx.createdAt,
            });
        }

        const providerCostUsd = (tx as any).financials?.costs?.provider?.totalProviderCostUsd;
        if (providerCostUsd && providerCostUsd > 0) {
            paneBItems.push({
                bucket: 'transaction_costs',
                amountUsd: providerCostUsd,
                eventId: tx.transactionId,
                eventType: 'fiat_payout',
                productPath,
                timestamp: tx.createdAt,
            });
        }
    }

    const trapCheck = detectDoubleCountTrap(cashImpacts, paneBItems, config.grossNetTreatment);
    if (trapCheck.hasTrap) {
        warnings.push(`DOUBLE-COUNT TRAP: ${trapCheck.description}`);
    }

    warnings.push(...validatePaneBNotInBridge(paneBItems));

    return { cashImpacts, paneBItems, warnings };
};

/**
 * Map an on-ramp deposit to treasury buckets.
 */
export const mapOnrampToBuckets = (
    deposit: {
        id: string;
        amountNative: number;
        amountUsd: number;
        asset: string;
        feeUsd?: number;
        spreadUsd?: number;
        timestamp: Date;
    },
    productPath: ProductPath = 'onramp'
): EventMappingResult => {
    const config = EVENT_MAPPING_CONFIGS[productPath];
    const warnings: string[] = [];

    const cashImpacts: CashImpact[] = [
        {
            bucket: 'customer_inflows',
            amountNative: deposit.amountNative,
            amountUsd: deposit.amountUsd,
            asset: deposit.asset,
            eventId: deposit.id,
            eventType: 'onramp_deposit',
            productPath,
            timestamp: deposit.timestamp,
        },
    ];

    const paneBItems: PaneBLineItem[] = [];

    if (deposit.feeUsd && deposit.feeUsd > 0) {
        paneBItems.push({
            bucket: 'fee_income',
            amountUsd: deposit.feeUsd,
            eventId: deposit.id,
            eventType: 'onramp_deposit',
            productPath,
            timestamp: deposit.timestamp,
        });
    }

    if (deposit.spreadUsd && deposit.spreadUsd > 0) {
        paneBItems.push({
            bucket: 'spread_income',
            amountUsd: deposit.spreadUsd,
            eventId: deposit.id,
            eventType: 'onramp_deposit',
            productPath,
            timestamp: deposit.timestamp,
        });
    }

    const trapCheck = detectDoubleCountTrap(cashImpacts, paneBItems, config.grossNetTreatment);
    if (trapCheck.hasTrap) {
        warnings.push(`DOUBLE-COUNT TRAP: ${trapCheck.description}`);
    }

    return { cashImpacts, paneBItems, warnings };
};

/**
 * Map a card create-and-fund transaction to treasury buckets.
 */
export const mapCardCreateAndFundToBuckets = (
    tx: {
        id: string;
        walletDebitUsd: number;
        faceUsd: number;
        creationFeeUsd: number;
        fundingFeeUsd: number;
        sourceToken: string;
        sourceNetwork: string;
        timestamp: Date;
    },
    productPath: ProductPath = 'card_create_and_fund'
): EventMappingResult => {
    const config = EVENT_MAPPING_CONFIGS[productPath];
    const warnings: string[] = [];

    const cashImpacts: CashImpact[] = [
        {
            bucket: 'customer_outflows',
            amountNative: tx.walletDebitUsd,
            amountUsd: tx.walletDebitUsd,
            asset: 'USD',
            eventId: tx.id,
            eventType: 'card_create_and_fund',
            productPath,
            timestamp: tx.timestamp,
            metadata: {
                faceUsd: tx.faceUsd,
                sourceToken: tx.sourceToken,
                sourceNetwork: tx.sourceNetwork,
            },
        },
    ];

    const paneBItems: PaneBLineItem[] = [];

    if (tx.creationFeeUsd > 0) {
        paneBItems.push({
            bucket: 'fee_income',
            amountUsd: tx.creationFeeUsd,
            eventId: tx.id,
            eventType: 'card_create_and_fund',
            productPath,
            timestamp: tx.timestamp,
        });
    }

    if (tx.fundingFeeUsd > 0) {
        paneBItems.push({
            bucket: 'fee_income',
            amountUsd: tx.fundingFeeUsd,
            eventId: tx.id,
            eventType: 'card_create_and_fund',
            productPath,
            timestamp: tx.timestamp,
        });
    }

    const trapCheck = detectDoubleCountTrap(cashImpacts, paneBItems, config.grossNetTreatment);
    if (trapCheck.hasTrap) {
        warnings.push(`DOUBLE-COUNT TRAP: ${trapCheck.description}`);
    }

    return { cashImpacts, paneBItems, warnings };
};

/**
 * Map a VAS transaction to treasury buckets.
 */
export const mapVasToBuckets = (
    tx: {
        id: string;
        amountNgn: number;
        amountUsd: number;
        feeUsd?: number;
        providerCostUsd?: number;
        serviceType: 'airtime' | 'data' | 'electricity';
        timestamp: Date;
    },
    productPath?: ProductPath
): EventMappingResult => {
    const resolvedPath =
        productPath ??
        (tx.serviceType === 'airtime'
            ? 'vas_airtime'
            : tx.serviceType === 'data'
              ? 'vas_data'
              : 'vas_electricity');

    const config = EVENT_MAPPING_CONFIGS[resolvedPath];
    const warnings: string[] = [];

    const cashImpacts: CashImpact[] = [
        {
            bucket: 'customer_outflows',
            amountNative: tx.amountNgn,
            amountUsd: tx.amountUsd,
            asset: 'NGN',
            eventId: tx.id,
            eventType: 'vas_payment',
            productPath: resolvedPath,
            timestamp: tx.timestamp,
        },
    ];

    const paneBItems: PaneBLineItem[] = [];

    if (tx.feeUsd && tx.feeUsd > 0) {
        paneBItems.push({
            bucket: 'fee_income',
            amountUsd: tx.feeUsd,
            eventId: tx.id,
            eventType: 'vas_payment',
            productPath: resolvedPath,
            timestamp: tx.timestamp,
        });
    }

    if (tx.providerCostUsd && tx.providerCostUsd > 0) {
        paneBItems.push({
            bucket: 'transaction_costs',
            amountUsd: tx.providerCostUsd,
            eventId: tx.id,
            eventType: 'vas_payment',
            productPath: resolvedPath,
            timestamp: tx.timestamp,
        });
    }

    const trapCheck = detectDoubleCountTrap(cashImpacts, paneBItems, config.grossNetTreatment);
    if (trapCheck.hasTrap) {
        warnings.push(`DOUBLE-COUNT TRAP: ${trapCheck.description}`);
    }

    return { cashImpacts, paneBItems, warnings };
};

export class EventBucketMapper extends Effect.Service<EventBucketMapper>()(
    'fx/treasury-recon/EventBucketMapper',
    {
        effect: Effect.gen(function* () {
            return {
                mapFiatPayoutToBuckets,
                mapOnrampToBuckets,
                mapCardCreateAndFundToBuckets,
                mapVasToBuckets,
                detectDoubleCountTrap,
                validatePaneBNotInBridge,
                getEventMappingConfig: (path: ProductPath) => EVENT_MAPPING_CONFIGS[path],
            };
        }),
    }
) {}
