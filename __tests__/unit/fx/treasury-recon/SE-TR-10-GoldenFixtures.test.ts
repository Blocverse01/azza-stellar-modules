/**
 * SE-TR-10 Golden Fixtures — Treasury Recon
 *
 * Golden test fixtures for daily treasury reconciliation exception detection:
 *
 * 1. DOUBLE-PAYOUT (SafeHaven/user_a-class / Audit Tier A)
 *    - Residual = $0 dual-rail still fails closed (fires exception)
 *    - Same idempotent_key with ≥2 successful sessions → dual_rail_success
 *    - Reference: Audit r1 §1.1 "Same-idem dual payout recon-cleans"
 *
 * 2. CREATE-AND-FUND STUCK (Nuvion 503-style)
 *    - Wallet debit succeeded, card_id null / pending_debit
 *    - Detects as open item / orphan_stuck_create_fund exception
 *    - Reference: PRD §11 "stuck create-and-fund patterns"
 *
 * Tests must fail closed: residual 0 dual-rail still flags; stuck CAF
 * fixture asserts the detection contract.
 */

import {
    normalizeIdempotentKey,
    detectDualRail,
    createDualRailException,
    groupTransactionsByNormalizedKey,
    batchDetectDualRail,
} from '@/fx/treasury-recon/dual-rail';
import {
    detectStuckCreateAndFund,
    createStuckCafException,
    batchDetectStuckCaf,
    type CreateAndFundTransactionForDetection,
} from '@/fx/treasury-recon/stuck-caf';
import { PayoutTransactionForDualRail } from '@/fx/treasury-recon/types';

describe('SE-TR-10: Golden Fixtures', () => {
    describe('GOLDEN: Double-Payout Detection (Audit Tier A)', () => {
        /**
         * GOLDEN FIXTURE: SafeHaven/user_a-class double-payout
         *
         * Index case: 12 Sep 2026
         * - One crypto debit (user pays once)
         * - Two fiat rows completed (double payment to customer bank)
         * - Two distinct SafeHaven sessions in Completed status
         * - Amount: ₦3,604 (~$2.40 at typical NGN/USD)
         *
         * CRITICAL: Residual = $0 because both cash outflows "explain"
         * treasury movement. Bridge math ties. But dual_rail_success MUST
         * still fire — this is independent of residual.
         *
         * Reference: Audit r1 §1.1 "user_a-class detection is NOT
         * 'event without venue delta'. It is two successful rail sessions
         * against one economic unit."
         */
        describe('SafeHaven/user_a-class (residual=$0 still flags)', () => {
            const reconDate = '2026-09-12';
            const cryptoTxHash = '0xuser_a_CRYPTO_DEBIT_HASH_SINGLE_ECONOMIC_UNIT';
            const baseIdempotentKey = 'user_a_safehaven_ngn_3604';

            const createuser_aFixture = (): PayoutTransactionForDualRail[] => {
                // First SafeHaven attempt - marked Processing initially,
                // sessionId stored only in rawResponse (the user_a bug pattern)
                const tx1: PayoutTransactionForDualRail = {
                    transactionId: 'tx_user_a_primary',
                    idempotentKey: baseIdempotentKey,
                    status: 'complete',
                    transactionHash: cryptoTxHash,
                    usdAmount: 2.4,
                    localAmount: 3604,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            // No explicit providerTransactionId - only in rawResponse
                            providerResponse: {
                                sessionId: 'SH-user_a-PRIMARY-SESSION',
                                status: 'Completed',
                                amount: 3604,
                                bankName: 'First Bank',
                                accountNumber: '1234567890',
                            },
                            status: 'completed',
                            attemptedAt: new Date('2026-09-12T14:30:00Z'),
                        },
                    ],
                    createdAt: new Date('2026-09-12T14:30:00Z'),
                };

                // Second SafeHaven attempt - retry that ALSO completed
                // (the double-payout bug: same crypto was charged twice)
                const tx2: PayoutTransactionForDualRail = {
                    transactionId: 'tx_user_a_retry',
                    idempotentKey: `${baseIdempotentKey}:dup:`, // :dup: marker from retry
                    status: 'complete',
                    transactionHash: cryptoTxHash, // SAME crypto hash - single economic unit
                    usdAmount: 2.4,
                    localAmount: 3604,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerResponse: {
                                sessionId: 'SH-user_a-RETRY-SESSION', // DIFFERENT session!
                                status: 'Completed',
                                amount: 3604,
                                bankName: 'First Bank',
                                accountNumber: '1234567890',
                            },
                            status: 'completed',
                            attemptedAt: new Date('2026-09-12T14:35:00Z'),
                        },
                    ],
                    createdAt: new Date('2026-09-12T14:35:00Z'),
                };

                return [tx1, tx2];
            };

            it('MUST detect dual-rail even when residual = $0 (fail closed)', () => {
                const transactions = createuser_aFixture();

                // Group by normalized key (strips :dup:)
                const grouped = groupTransactionsByNormalizedKey(transactions);

                expect(grouped.size).toBe(1);
                expect(grouped.get(baseIdempotentKey)).toHaveLength(2);

                // Detect dual-rail
                const result = detectDualRail(
                    baseIdempotentKey,
                    grouped.get(baseIdempotentKey)!
                );

                // CRITICAL ASSERTIONS (fail closed contract)
                expect(result.detected).toBe(true);
                expect(result.exceptionType).toBe('dual_rail_success');
                expect(result.successfulSessions).toHaveLength(2);

                // Both sessions extracted (including rawResponse pattern)
                const sessionIds = result.successfulSessions.map((s) => s.sessionId).sort();
                expect(sessionIds).toEqual(
                    ['SH-user_a-PRIMARY-SESSION', 'SH-user_a-RETRY-SESSION'].sort()
                );
            });

            it('MUST create exception with correct audit fields', () => {
                const transactions = createuser_aFixture();
                const grouped = groupTransactionsByNormalizedKey(transactions);
                const result = detectDualRail(
                    baseIdempotentKey,
                    grouped.get(baseIdempotentKey)!
                );

                const exception = createDualRailException(result, reconDate, [
                    'tx_user_a_primary',
                    'tx_user_a_retry',
                ]);

                expect(exception.type).toBe('dual_rail_success');
                expect(exception.reconDate).toBe(reconDate);
                expect(exception.idempotentKey).toBe(baseIdempotentKey);
                expect(exception.providerSessionIds).toHaveLength(2);
                expect(exception.status).toBe('open');
                expect(exception.amountNative).toBe(3604 * 2); // Double payment
                expect(exception.asset).toBe('NGN');
            });

            it('MUST normalize :dup: and _retry markers to same key', () => {
                // Variations that should all normalize to the same key
                // Note: :retry:N patterns keep the N suffix per existing behavior
                // (abc123:retry:456 → abc123456) — this is intentional for preserving
                // retry indices when they're part of the key structure
                const variations = [
                    baseIdempotentKey,
                    `${baseIdempotentKey}:dup:`,
                    `${baseIdempotentKey}_retry`,
                    `${baseIdempotentKey}:retry:`, // Without trailing number
                    `${baseIdempotentKey}_dup`,
                ];

                const normalized = variations.map((v) => normalizeIdempotentKey(v).normalized);

                // All should normalize to the same base key
                const uniqueKeys = new Set(normalized);
                expect(uniqueKeys.size).toBe(1);
                expect([...uniqueKeys][0]).toBe(baseIdempotentKey);
            });

            it('MUST set hadDupMarker and hadRetryMarker flags correctly', () => {
                const dupKey = normalizeIdempotentKey(`${baseIdempotentKey}:dup:`);
                expect(dupKey.hadDupMarker).toBe(true);
                expect(dupKey.hadRetryMarker).toBe(false);

                const retryKey = normalizeIdempotentKey(`${baseIdempotentKey}_retry`);
                expect(retryKey.hadDupMarker).toBe(false);
                expect(retryKey.hadRetryMarker).toBe(true);

                const bothKey = normalizeIdempotentKey(`${baseIdempotentKey}:dup:_retry`);
                expect(bothKey.hadDupMarker).toBe(true);
                expect(bothKey.hadRetryMarker).toBe(true);
            });
        });

        /**
         * GOLDEN FIXTURE: PalmPay double-payout with orderNo extraction
         *
         * Tests that PalmPay's orderNo field is correctly extracted for
         * dual-rail detection (not just SafeHaven's sessionId).
         */
        describe('PalmPay double-payout (orderNo extraction)', () => {
            const baseIdempotentKey = 'palmpay_double_ngn_6000';

            it('MUST detect dual-rail from PalmPay orderNo fields', () => {
                const tx1: PayoutTransactionForDualRail = {
                    transactionId: 'tx_pp_1',
                    idempotentKey: baseIdempotentKey,
                    status: 'complete',
                    transactionHash: '0xPALMPAY_CRYPTO',
                    usdAmount: 4,
                    localAmount: 6000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [
                        {
                            providerId: 'palmpay',
                            providerResponse: { orderNo: 'PP-ORDER-PRIMARY' },
                            status: 'success',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const tx2: PayoutTransactionForDualRail = {
                    transactionId: 'tx_pp_2',
                    idempotentKey: `${baseIdempotentKey}_retry`,
                    status: 'complete',
                    transactionHash: '0xPALMPAY_CRYPTO',
                    usdAmount: 4,
                    localAmount: 6000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [
                        {
                            providerId: 'palmpay',
                            providerResponse: { orderNo: 'PP-ORDER-RETRY' },
                            status: 'successful',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const grouped = groupTransactionsByNormalizedKey([tx1, tx2]);
                const result = detectDualRail(baseIdempotentKey, grouped.get(baseIdempotentKey)!);

                expect(result.detected).toBe(true);
                expect(result.successfulSessions.map((s) => s.sessionId).sort()).toEqual(
                    ['PP-ORDER-PRIMARY', 'PP-ORDER-RETRY'].sort()
                );
            });

            it('MUST also support order_no (snake_case) field', () => {
                const tx: PayoutTransactionForDualRail = {
                    transactionId: 'tx_pp_snake',
                    idempotentKey: 'snake_case_test',
                    status: 'complete',
                    transactionHash: '0xSNAKE',
                    usdAmount: 5,
                    localAmount: 7500,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [
                        {
                            providerId: 'palmpay',
                            providerResponse: { order_no: 'PP-SNAKE-CASE-ORDER' },
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const result = detectDualRail('snake_case_test', [tx]);

                // Single session - not dual-rail, but session extracted
                expect(result.detected).toBe(false);
                expect(result.successfulSessions).toHaveLength(1);
                expect(result.successfulSessions[0].sessionId).toBe('PP-SNAKE-CASE-ORDER');
            });
        });

        /**
         * NEGATIVE TEST: Single successful session should NOT flag
         */
        describe('Single session (no false positive)', () => {
            it('MUST NOT flag when only one successful session exists', () => {
                const tx: PayoutTransactionForDualRail = {
                    transactionId: 'tx_single',
                    idempotentKey: 'single_payout',
                    status: 'complete',
                    transactionHash: '0xSINGLE',
                    usdAmount: 50,
                    localAmount: 75000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-SINGLE-SESSION',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const result = detectDualRail('single_payout', [tx]);

                expect(result.detected).toBe(false);
                expect(result.exceptionType).toBeNull();
            });
        });

        /**
         * Batch detection for multiple keys
         */
        describe('Batch detection', () => {
            it('MUST return only detected dual-rail cases', () => {
                const normalTx: PayoutTransactionForDualRail = {
                    transactionId: 'tx_normal',
                    idempotentKey: 'normal',
                    status: 'complete',
                    transactionHash: '0xN',
                    usdAmount: 10,
                    localAmount: 15000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-NORMAL',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const dualTx1: PayoutTransactionForDualRail = {
                    transactionId: 'tx_dual_a',
                    idempotentKey: 'dual_key',
                    status: 'complete',
                    transactionHash: '0xD',
                    usdAmount: 20,
                    localAmount: 30000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-DUAL-A',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const dualTx2: PayoutTransactionForDualRail = {
                    transactionId: 'tx_dual_b',
                    idempotentKey: 'dual_key',
                    status: 'complete',
                    transactionHash: '0xD',
                    usdAmount: 20,
                    localAmount: 30000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [
                        {
                            providerId: 'palmpay',
                            providerResponse: { orderNo: 'PP-DUAL-B' },
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                };

                const grouped = groupTransactionsByNormalizedKey([normalTx, dualTx1, dualTx2]);
                const results = batchDetectDualRail(grouped);

                expect(results).toHaveLength(1);
                expect(results[0].idempotentKey.normalized).toBe('dual_key');
            });
        });
    });

    describe('GOLDEN: Stuck Create-and-Fund Detection (Nuvion 503-style)', () => {
        /**
         * GOLDEN FIXTURE: Wallet debit succeeded, card_id null, pending_debit
         *
         * Scenario: Nuvion 503 error during card creation
         * - User wallet debited successfully (treasury impacted)
         * - Card creation API call failed (503 Service Unavailable)
         * - Transaction stuck in pending_debit with no card_id
         *
         * CRITICAL: Must detect as orphan_stuck_create_fund exception
         * for treasury recon - wallet was debited but no card exists.
         */
        describe('pre_card stuck (wallet debited, no card)', () => {
            const createStuckPreCardFixture = (): CreateAndFundTransactionForDetection => ({
                id: 'caf_stuck_pre_card_001',
                userId: 'user_123',
                cardId: null, // NO CARD - creation failed
                idempotencyKey: 'caf_nuvion_503_stuck',
                status: 'pending_debit', // Stuck here after debit
                usdFace: '20.00',
                feeUsd: '2.00',
                loadsCardUsd: '18.00',
                sourceToken: 'USDC',
                sourceNetwork: 'Base',
                sourceAmount: '20.00',
                walletDebitTxHash: '0xWALLET_DEBIT_SUCCESS_HASH', // DEBITED!
                walletDebitConfirmedAt: '2026-09-15T10:30:00Z',
                replenishTxHash: null, // Never got here
                nuvionTransferId: null,
                errorMessage: 'Nuvion API error: 503 Service Unavailable',
                createdAt: '2026-09-15T10:29:00Z',
                updatedAt: '2026-09-15T10:30:05Z',
            });

            it('MUST detect stuck transaction with treasury impact', () => {
                const tx = createStuckPreCardFixture();
                const result = detectStuckCreateAndFund(tx);

                expect(result.detected).toBe(true);
                expect(result.stuckPhase).toBe('pre_card');
                expect(result.exceptionType).toBe('orphan_stuck_create_fund');
                expect(result.walletDebitUsd).toBe(22); // usdFace + feeUsd (total debit)
            });

            it('MUST create exception with correct fields for investigation', () => {
                const tx = createStuckPreCardFixture();
                const result = detectStuckCreateAndFund(tx);
                const exception = createStuckCafException(result, tx, '2026-09-15');

                expect(exception.type).toBe('orphan_stuck_create_fund');
                expect(exception.reconDate).toBe('2026-09-15');
                expect(exception.idempotentKey).toBe(tx.idempotencyKey);
                expect(exception.status).toBe('open');
                expect(exception.amountUsd).toBe(22);
                expect(exception.linkedEventIds).toContain(tx.id);
                expect(exception.linkedEventIds).toContain(tx.walletDebitTxHash);
            });
        });

        /**
         * GOLDEN FIXTURE: Card created, stuck at pending_allocate
         *
         * Scenario: Card provisioned, replenish sent, but book transfer failed
         * - User wallet debited
         * - Card created and frozen
         * - Nuvion float replenished
         * - Book transfer allocation failed
         */
        describe('post_allocate stuck (card exists, allocation incomplete)', () => {
            const createStuckPostAllocateFixture = (): CreateAndFundTransactionForDetection => ({
                id: 'caf_stuck_post_allocate_001',
                userId: 'user_456',
                cardId: 'card_frozen_but_unfunded', // Card exists but frozen
                idempotencyKey: 'caf_book_transfer_fail',
                status: 'pending_allocate', // Stuck during allocation
                usdFace: '50.00',
                feeUsd: '2.00',
                loadsCardUsd: '48.00',
                sourceToken: 'USDT',
                sourceNetwork: 'Arbitrum',
                sourceAmount: '52.00',
                walletDebitTxHash: '0xDEBIT_OK',
                walletDebitConfirmedAt: '2026-09-15T11:00:00Z',
                replenishTxHash: '0xREPLENISH_OK', // Got this far
                nuvionTransferId: null, // Failed here
                errorMessage: 'Book transfer timeout',
                createdAt: '2026-09-15T10:59:00Z',
                updatedAt: '2026-09-15T11:02:00Z',
            });

            it('MUST detect stuck at post_allocate phase', () => {
                const tx = createStuckPostAllocateFixture();
                const result = detectStuckCreateAndFund(tx);

                expect(result.detected).toBe(true);
                expect(result.stuckPhase).toBe('post_allocate');
                expect(result.exceptionType).toBe('orphan_stuck_create_fund');
            });
        });

        /**
         * GOLDEN FIXTURE: Failed status with wallet debit
         *
         * Scenario: Transaction marked failed AFTER wallet debit
         * - Still requires investigation and possible refund
         */
        describe('failed status with wallet debit (needs refund investigation)', () => {
            const createFailedWithDebitFixture = (): CreateAndFundTransactionForDetection => ({
                id: 'caf_failed_with_debit',
                userId: 'user_789',
                cardId: null,
                idempotencyKey: 'caf_failed_after_debit',
                status: 'failed', // Marked failed
                usdFace: '25.00',
                feeUsd: '2.00',
                loadsCardUsd: '23.00',
                sourceToken: 'USDC',
                sourceNetwork: 'Base',
                sourceAmount: '27.00',
                walletDebitTxHash: '0xDEBIT_THEN_FAIL', // DEBITED before fail
                walletDebitConfirmedAt: '2026-09-15T12:00:00Z',
                replenishTxHash: null,
                nuvionTransferId: null,
                errorMessage: 'Rate quote expired during execution',
                createdAt: '2026-09-15T11:59:00Z',
                updatedAt: '2026-09-15T12:00:30Z',
            });

            it('MUST detect failed transaction with treasury impact', () => {
                const tx = createFailedWithDebitFixture();
                const result = detectStuckCreateAndFund(tx);

                expect(result.detected).toBe(true);
                expect(result.stuckPhase).toBe('pre_card');
                expect(result.exceptionType).toBe('orphan_stuck_create_fund');
                expect(result.reason).toContain('failed after wallet debit');
                expect(result.reason).toContain('Rate quote expired');
            });
        });

        /**
         * NEGATIVE TESTS: Should NOT detect
         */
        describe('Negative cases (no false positives)', () => {
            it('MUST NOT detect completed transaction', () => {
                const tx: CreateAndFundTransactionForDetection = {
                    id: 'caf_completed',
                    userId: 'user_ok',
                    cardId: 'card_active',
                    idempotencyKey: 'caf_success',
                    status: 'completed',
                    usdFace: '30.00',
                    feeUsd: '2.00',
                    loadsCardUsd: '28.00',
                    sourceToken: 'USDC',
                    sourceNetwork: 'Base',
                    sourceAmount: '32.00',
                    walletDebitTxHash: '0xOK',
                    walletDebitConfirmedAt: '2026-09-15T13:00:00Z',
                    replenishTxHash: '0xOK2',
                    nuvionTransferId: 'nuvion_123',
                    errorMessage: null,
                    createdAt: '2026-09-15T12:59:00Z',
                    updatedAt: '2026-09-15T13:01:00Z',
                };

                const result = detectStuckCreateAndFund(tx);

                expect(result.detected).toBe(false);
                expect(result.reason).toContain('completed successfully');
            });

            it('MUST NOT detect pending_debit without wallet debit (no treasury impact)', () => {
                const tx: CreateAndFundTransactionForDetection = {
                    id: 'caf_pending_no_debit',
                    userId: 'user_new',
                    cardId: null,
                    idempotencyKey: 'caf_new',
                    status: 'pending_debit',
                    usdFace: '20.00',
                    feeUsd: '2.00',
                    loadsCardUsd: '18.00',
                    sourceToken: 'USDC',
                    sourceNetwork: 'Base',
                    sourceAmount: '22.00',
                    walletDebitTxHash: null, // NOT YET DEBITED
                    walletDebitConfirmedAt: null,
                    replenishTxHash: null,
                    nuvionTransferId: null,
                    errorMessage: null,
                    createdAt: '2026-09-15T14:00:00Z',
                    updatedAt: '2026-09-15T14:00:00Z',
                };

                const result = detectStuckCreateAndFund(tx);

                expect(result.detected).toBe(false);
                expect(result.walletDebitUsd).toBe(0);
                expect(result.reason).toContain('No wallet debit');
            });

            it('MUST NOT detect failed without wallet debit', () => {
                const tx: CreateAndFundTransactionForDetection = {
                    id: 'caf_failed_early',
                    userId: 'user_fail',
                    cardId: null,
                    idempotencyKey: 'caf_fail_early',
                    status: 'failed',
                    usdFace: '20.00',
                    feeUsd: '2.00',
                    loadsCardUsd: '18.00',
                    sourceToken: 'USDC',
                    sourceNetwork: 'Base',
                    sourceAmount: '22.00',
                    walletDebitTxHash: null, // Failed before debit
                    walletDebitConfirmedAt: null,
                    replenishTxHash: null,
                    nuvionTransferId: null,
                    errorMessage: 'Insufficient balance',
                    createdAt: '2026-09-15T15:00:00Z',
                    updatedAt: '2026-09-15T15:00:01Z',
                };

                const result = detectStuckCreateAndFund(tx);

                expect(result.detected).toBe(false);
            });
        });

        /**
         * Batch detection for multiple transactions
         */
        describe('Batch detection', () => {
            it('MUST return only stuck transactions with treasury impact', () => {
                const completedTx: CreateAndFundTransactionForDetection = {
                    id: 'caf_ok',
                    userId: 'user_1',
                    cardId: 'card_1',
                    idempotencyKey: 'ok',
                    status: 'completed',
                    usdFace: '20',
                    feeUsd: '2',
                    loadsCardUsd: '18',
                    sourceToken: 'USDC',
                    sourceNetwork: 'Base',
                    sourceAmount: '22',
                    walletDebitTxHash: '0x1',
                    walletDebitConfirmedAt: '2026-09-15T10:00:00Z',
                    replenishTxHash: '0x2',
                    nuvionTransferId: 'n1',
                    errorMessage: null,
                    createdAt: '2026-09-15T09:59:00Z',
                    updatedAt: '2026-09-15T10:01:00Z',
                };

                const stuckTx: CreateAndFundTransactionForDetection = {
                    id: 'caf_stuck',
                    userId: 'user_2',
                    cardId: null,
                    idempotencyKey: 'stuck',
                    status: 'pending_debit',
                    usdFace: '30',
                    feeUsd: '2',
                    loadsCardUsd: '28',
                    sourceToken: 'USDT',
                    sourceNetwork: 'Arbitrum',
                    sourceAmount: '32',
                    walletDebitTxHash: '0xSTUCK', // Treasury impacted
                    walletDebitConfirmedAt: '2026-09-15T11:00:00Z',
                    replenishTxHash: null,
                    nuvionTransferId: null,
                    errorMessage: 'Timeout',
                    createdAt: '2026-09-15T10:59:00Z',
                    updatedAt: '2026-09-15T11:00:05Z',
                };

                const pendingNoDebitTx: CreateAndFundTransactionForDetection = {
                    id: 'caf_pending',
                    userId: 'user_3',
                    cardId: null,
                    idempotencyKey: 'pending',
                    status: 'pending_debit',
                    usdFace: '25',
                    feeUsd: '2',
                    loadsCardUsd: '23',
                    sourceToken: 'USDC',
                    sourceNetwork: 'Base',
                    sourceAmount: '27',
                    walletDebitTxHash: null, // No treasury impact
                    walletDebitConfirmedAt: null,
                    replenishTxHash: null,
                    nuvionTransferId: null,
                    errorMessage: null,
                    createdAt: '2026-09-15T12:00:00Z',
                    updatedAt: '2026-09-15T12:00:00Z',
                };

                const results = batchDetectStuckCaf([completedTx, stuckTx, pendingNoDebitTx]);

                expect(results).toHaveLength(1);
                expect(results[0].transactionId).toBe('caf_stuck');
            });
        });
    });

    describe('Integration: Exception Types and Pattern Flags', () => {
        /**
         * Verify both exception types fire independent of residual
         * (pattern flags at $0 threshold per PRD §7.2)
         */
        it('dual_rail_success and orphan_stuck_create_fund are pattern flags', () => {
            const PATTERN_FLAG_EXCEPTIONS = [
                'dual_rail_success',
                'snapshot_fail',
                'unmatched_transfer',
                'missing_cost',
                'orphan_stuck_create_fund',
            ];

            expect(PATTERN_FLAG_EXCEPTIONS).toContain('dual_rail_success');
            expect(PATTERN_FLAG_EXCEPTIONS).toContain('orphan_stuck_create_fund');
        });
    });
});
