/**
 * Event Bucket Mapper Tests — SE-TR-6
 *
 * Tests for mutually exclusive bucket assignment and double-count trap detection.
 * Reference: PRD §7.4
 */

import {
    detectDoubleCountTrap,
    mapFiatPayoutToBuckets,
    mapOnrampToBuckets,
    mapCardCreateAndFundToBuckets,
    mapVasToBuckets,
    validatePaneBNotInBridge,
} from '@/fx/treasury-recon/event-mapper';
import { EVENT_MAPPING_CONFIGS } from '@/fx/treasury-recon/constants';
import { CashImpact, PaneBLineItem, PayoutTransactionForDualRail } from '@/fx/treasury-recon/types';

describe('EventBucketMapper', () => {
    describe('detectDoubleCountTrap', () => {
        it('should detect fee_as_extra_cash trap when net cash + fee_income from same event', () => {
            const eventId = 'tx_123';
            const cashImpacts: CashImpact[] = [
                {
                    bucket: 'customer_inflows',
                    amountNative: 150000,
                    amountUsd: 100,
                    asset: 'NGN',
                    eventId,
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
            ];

            const paneBItems: PaneBLineItem[] = [
                {
                    bucket: 'fee_income',
                    amountUsd: 2.5,
                    eventId,
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
            ];

            const result = detectDoubleCountTrap(cashImpacts, paneBItems, 'net_cash_embedded_fee');

            expect(result.hasTrap).toBe(true);
            expect(result.trapType).toBe('fee_as_extra_cash');
            expect(result.description).toContain(eventId);
        });

        it('should NOT detect trap when events are different', () => {
            const cashImpacts: CashImpact[] = [
                {
                    bucket: 'customer_outflows',
                    amountNative: 150000,
                    amountUsd: 100,
                    asset: 'NGN',
                    eventId: 'tx_123',
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
            ];

            const paneBItems: PaneBLineItem[] = [
                {
                    bucket: 'fee_income',
                    amountUsd: 2.5,
                    eventId: 'tx_456', // Different event
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
            ];

            const result = detectDoubleCountTrap(cashImpacts, paneBItems, 'net_cash_embedded_fee');

            expect(result.hasTrap).toBe(false);
        });

        it('should detect spread_as_cash trap when spread embedded in flow AND spread_income', () => {
            const eventId = 'tx_789';
            const cashImpacts: CashImpact[] = [
                {
                    bucket: 'customer_inflows',
                    amountNative: 100,
                    amountUsd: 100,
                    asset: 'USDT',
                    eventId,
                    eventType: 'onramp_deposit',
                    productPath: 'onramp',
                    timestamp: new Date(),
                    metadata: { includesSpread: true }, // Spread already in cash flow
                },
            ];

            const paneBItems: PaneBLineItem[] = [
                {
                    bucket: 'spread_income',
                    amountUsd: 5,
                    eventId,
                    eventType: 'onramp_deposit',
                    productPath: 'onramp',
                    timestamp: new Date(),
                },
            ];

            const result = detectDoubleCountTrap(cashImpacts, paneBItems, 'gross_cash_separate_fee');

            expect(result.hasTrap).toBe(true);
            expect(result.trapType).toBe('spread_as_cash');
        });

        it('should NOT detect trap for correct gross cash + separate fee', () => {
            const eventId = 'tx_abc';
            const cashImpacts: CashImpact[] = [
                {
                    bucket: 'customer_inflows',
                    amountNative: 100,
                    amountUsd: 100,
                    asset: 'USDT',
                    eventId,
                    eventType: 'onramp_deposit',
                    productPath: 'onramp',
                    timestamp: new Date(),
                    // No includesFee flag - fee is separate
                },
            ];

            const paneBItems: PaneBLineItem[] = [
                {
                    bucket: 'fee_income',
                    amountUsd: 2.5,
                    eventId,
                    eventType: 'onramp_deposit',
                    productPath: 'onramp',
                    timestamp: new Date(),
                },
            ];

            const result = detectDoubleCountTrap(cashImpacts, paneBItems, 'gross_cash_separate_fee');

            expect(result.hasTrap).toBe(false);
        });

        it('should handle no_fee treatment without traps', () => {
            const eventId = 'tx_spend';
            const cashImpacts: CashImpact[] = [
                {
                    bucket: 'customer_outflows',
                    amountNative: 50,
                    amountUsd: 50,
                    asset: 'USD',
                    eventId,
                    eventType: 'card_spend',
                    productPath: 'card_spend',
                    timestamp: new Date(),
                },
            ];

            const paneBItems: PaneBLineItem[] = []; // No Pane B for card spend

            const result = detectDoubleCountTrap(cashImpacts, paneBItems, 'no_fee');

            expect(result.hasTrap).toBe(false);
        });
    });

    describe('validatePaneBNotInBridge', () => {
        it('should accept valid Pane B buckets', () => {
            const paneBItems: PaneBLineItem[] = [
                {
                    bucket: 'fee_income',
                    amountUsd: 2.5,
                    eventId: 'tx_1',
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
                {
                    bucket: 'spread_income',
                    amountUsd: 1.5,
                    eventId: 'tx_1',
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
                {
                    bucket: 'transaction_costs',
                    amountUsd: 0.5,
                    eventId: 'tx_1',
                    eventType: 'fiat_payout',
                    productPath: 'fiat_payout_safehaven',
                    timestamp: new Date(),
                },
            ];

            const warnings = validatePaneBNotInBridge(paneBItems);

            expect(warnings).toHaveLength(0);
        });
    });

    describe('mapFiatPayoutToBuckets', () => {
        const baseTransaction: PayoutTransactionForDualRail = {
            transactionId: 'tx_payout_001',
            idempotentKey: 'idem_abc123',
            status: 'complete',
            transactionHash: '0xabc123',
            usdAmount: 100,
            localAmount: 150000,
            localCurrencySymbol: 'NGN',
            currentProvider: 'safehaven',
            providerAttempts: [],
            createdAt: new Date(),
        };

        it('should map completed SafeHaven payout to customer_outflows', () => {
            const result = mapFiatPayoutToBuckets(baseTransaction, 'fiat_payout_safehaven');

            expect(result.cashImpacts).toHaveLength(1);
            expect(result.cashImpacts[0].bucket).toBe('customer_outflows');
            expect(result.cashImpacts[0].amountNative).toBe(150000);
            expect(result.cashImpacts[0].amountUsd).toBe(100);
            expect(result.cashImpacts[0].asset).toBe('NGN');
        });

        it('should NOT map incomplete payout to any bucket', () => {
            const pendingTx: PayoutTransactionForDualRail = {
                ...baseTransaction,
                status: 'pending',
            };

            const result = mapFiatPayoutToBuckets(pendingTx, 'fiat_payout_safehaven');

            expect(result.cashImpacts).toHaveLength(0);
            expect(result.paneBItems).toHaveLength(0);
        });

        it('should include fee_income in Pane B when financials present', () => {
            const txWithFinancials = {
                ...baseTransaction,
                financials: {
                    platformRevenue: {
                        platformFeeUsd: 2.5,
                        platformFeePercentage: 0.025,
                    },
                    costs: {
                        provider: {
                            totalProviderCostUsd: 0.1,
                        },
                    },
                },
            };

            const result = mapFiatPayoutToBuckets(
                txWithFinancials as any,
                'fiat_payout_safehaven'
            );

            expect(result.paneBItems.find((p) => p.bucket === 'fee_income')).toBeDefined();
            expect(result.paneBItems.find((p) => p.bucket === 'transaction_costs')).toBeDefined();
        });
    });

    describe('mapOnrampToBuckets', () => {
        it('should map onramp deposit to customer_inflows', () => {
            const deposit = {
                id: 'deposit_001',
                amountNative: 100,
                amountUsd: 100,
                asset: 'USDT',
                feeUsd: 2.5,
                spreadUsd: 1.5,
                timestamp: new Date(),
            };

            const result = mapOnrampToBuckets(deposit);

            expect(result.cashImpacts).toHaveLength(1);
            expect(result.cashImpacts[0].bucket).toBe('customer_inflows');
            expect(result.cashImpacts[0].amountUsd).toBe(100);

            expect(result.paneBItems).toHaveLength(2);
            expect(result.paneBItems.find((p) => p.bucket === 'fee_income')?.amountUsd).toBe(2.5);
            expect(result.paneBItems.find((p) => p.bucket === 'spread_income')?.amountUsd).toBe(1.5);
        });

        it('should handle onramp with no fees', () => {
            const deposit = {
                id: 'deposit_002',
                amountNative: 50,
                amountUsd: 50,
                asset: 'USDC',
                timestamp: new Date(),
            };

            const result = mapOnrampToBuckets(deposit);

            expect(result.cashImpacts).toHaveLength(1);
            expect(result.paneBItems).toHaveLength(0);
            expect(result.warnings).toHaveLength(0);
        });
    });

    describe('mapCardCreateAndFundToBuckets', () => {
        it('should map card create-and-fund to customer_outflows with fee_income', () => {
            const tx = {
                id: 'card_cf_001',
                walletDebitUsd: 107.5, // 100 face + 5 creation fee + 2.5 funding fee
                faceUsd: 100,
                creationFeeUsd: 5,
                fundingFeeUsd: 2.5,
                sourceToken: 'USDT',
                sourceNetwork: 'base',
                timestamp: new Date(),
            };

            const result = mapCardCreateAndFundToBuckets(tx);

            expect(result.cashImpacts).toHaveLength(1);
            expect(result.cashImpacts[0].bucket).toBe('customer_outflows');
            expect(result.cashImpacts[0].amountUsd).toBe(107.5);

            // Two fee_income entries (creation + funding)
            const feeItems = result.paneBItems.filter((p) => p.bucket === 'fee_income');
            expect(feeItems).toHaveLength(2);
            expect(feeItems.reduce((sum, f) => sum + f.amountUsd, 0)).toBe(7.5);
        });

        it('should handle card create-and-fund with zero fees (cNGN)', () => {
            const tx = {
                id: 'card_cf_002',
                walletDebitUsd: 100,
                faceUsd: 100,
                creationFeeUsd: 0, // First card free
                fundingFeeUsd: 0, // cNGN has no funding fee
                sourceToken: 'cNGN',
                sourceNetwork: 'base',
                timestamp: new Date(),
            };

            const result = mapCardCreateAndFundToBuckets(tx);

            expect(result.cashImpacts).toHaveLength(1);
            expect(result.cashImpacts[0].amountUsd).toBe(100);
            expect(result.paneBItems).toHaveLength(0);
        });
    });

    describe('mapVasToBuckets', () => {
        it('should map airtime purchase to customer_outflows', () => {
            const tx = {
                id: 'vas_001',
                amountNgn: 1000,
                amountUsd: 0.67,
                feeUsd: 0.05,
                providerCostUsd: 0.02,
                serviceType: 'airtime' as const,
                timestamp: new Date(),
            };

            const result = mapVasToBuckets(tx);

            expect(result.cashImpacts).toHaveLength(1);
            expect(result.cashImpacts[0].bucket).toBe('customer_outflows');
            expect(result.cashImpacts[0].productPath).toBe('vas_airtime');

            expect(result.paneBItems).toHaveLength(2);
            expect(result.paneBItems.find((p) => p.bucket === 'fee_income')).toBeDefined();
            expect(result.paneBItems.find((p) => p.bucket === 'transaction_costs')).toBeDefined();
        });

        it('should map electricity to correct path', () => {
            const tx = {
                id: 'vas_002',
                amountNgn: 5000,
                amountUsd: 3.33,
                serviceType: 'electricity' as const,
                timestamp: new Date(),
            };

            const result = mapVasToBuckets(tx);

            expect(result.cashImpacts[0].productPath).toBe('vas_electricity');
        });
    });

    describe('EVENT_MAPPING_CONFIGS', () => {
        it('should have configs for all product paths', () => {
            const expectedPaths = [
                'onramp',
                'fiat_payout_safehaven',
                'fiat_payout_palmpay',
                'fiat_payout_other',
                'card_create_and_fund',
                'card_fund',
                'card_spend',
                'vas_airtime',
                'vas_data',
                'vas_electricity',
                'cross_border_payout',
            ];

            for (const path of expectedPaths) {
                expect(EVENT_MAPPING_CONFIGS[path as keyof typeof EVENT_MAPPING_CONFIGS]).toBeDefined();
            }
        });

        it('should document gross vs net treatment for all paths', () => {
            for (const [path, config] of Object.entries(EVENT_MAPPING_CONFIGS)) {
                expect(config.grossNetTreatment).toBeDefined();
                expect(config.description).toBeTruthy();
                expect(config.description.length).toBeGreaterThan(20); // Meaningful description
            }
        });

        it('should never put Pane B buckets in cash bridge', () => {
            const paneBBuckets = ['fee_income', 'spread_income', 'transaction_costs'];
            const cashBuckets = [
                'customer_inflows',
                'customer_outflows',
                'treasury_transfers',
                'opex_outflows',
                'other_explained',
            ];

            for (const config of Object.values(EVENT_MAPPING_CONFIGS)) {
                expect(cashBuckets).toContain(config.cashBucket);

                for (const paneBBucket of config.paneBBuckets) {
                    expect(paneBBuckets).toContain(paneBBucket);
                }
            }
        });
    });
});
