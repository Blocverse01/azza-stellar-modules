/**
 * Dual-Rail Detector Tests — SE-TR-8
 *
 * Tests for dual-rail success detection including:
 * - Same idempotent_key with ≥2 successful sessions → flag
 * - Residual = $0 still flags (user_a-class)
 * - Normalize :dup: / _retry markers
 * - SafeHaven/user_a-class golden fixture
 */

import {
    normalizeIdempotentKey,
    extractProviderSessionId,
    extractSuccessfulSessions,
    detectDualRail,
    createDualRailException,
    batchDetectDualRail,
    groupTransactionsByNormalizedKey,
    isSuccessStatus,
} from '@/fx/treasury-recon/dual-rail';
import { PayoutTransactionForDualRail } from '@/fx/treasury-recon/types';

describe('DualRailDetector', () => {
    describe('normalizeIdempotentKey', () => {
        it('should strip :dup: marker from key', () => {
            const result = normalizeIdempotentKey('abc123:dup:retry1');

            expect(result.normalized).toBe('abc123retry1');
            expect(result.hadDupMarker).toBe(true);
            expect(result.original).toBe('abc123:dup:retry1');
        });

        it('should strip _retry marker from key', () => {
            const result = normalizeIdempotentKey('abc123_retry');

            expect(result.normalized).toBe('abc123');
            expect(result.hadRetryMarker).toBe(true);
        });

        it('should strip :retry: marker from key', () => {
            const result = normalizeIdempotentKey('abc123:retry:456');

            expect(result.normalized).toBe('abc123456');
            expect(result.hadRetryMarker).toBe(true);
        });

        it('should strip trailing _dup marker', () => {
            const result = normalizeIdempotentKey('abc123_dup');

            expect(result.normalized).toBe('abc123');
            expect(result.hadDupMarker).toBe(true);
        });

        it('should lowercase and trim the result', () => {
            const result = normalizeIdempotentKey('  ABC123  ');

            expect(result.normalized).toBe('abc123');
        });

        it('should handle keys without any markers', () => {
            const result = normalizeIdempotentKey('cleankey123');

            expect(result.normalized).toBe('cleankey123');
            expect(result.hadDupMarker).toBe(false);
            expect(result.hadRetryMarker).toBe(false);
        });

        it('should handle multiple markers in same key', () => {
            const result = normalizeIdempotentKey('key:dup:_retry:retry:suffix');

            expect(result.normalized).toBe('keysuffix');
            expect(result.hadDupMarker).toBe(true);
            expect(result.hadRetryMarker).toBe(true);
        });
    });

    describe('extractProviderSessionId', () => {
        it('should return providerTransactionId when present', () => {
            const attempt = {
                providerId: 'safehaven',
                providerTransactionId: 'SH-12345',
                providerResponse: { sessionId: 'ignored' },
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBe('SH-12345');
        });

        it('should extract sessionId from providerResponse for SafeHaven', () => {
            const attempt = {
                providerId: 'safehaven',
                providerResponse: { sessionId: 'SH-67890' },
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBe('SH-67890');
        });

        it('should extract orderNo from providerResponse for PalmPay', () => {
            const attempt = {
                providerId: 'palmpay',
                providerResponse: { orderNo: 'PP-ORDER-123' },
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBe('PP-ORDER-123');
        });

        it('should extract order_no (snake_case) from providerResponse', () => {
            const attempt = {
                providerId: 'palmpay',
                providerResponse: { order_no: 'PP-ORDER-456' },
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBe('PP-ORDER-456');
        });

        it('should extract transferId from providerResponse', () => {
            const attempt = {
                providerId: 'other',
                providerResponse: { transferId: 'TRF-789' },
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBe('TRF-789');
        });

        it('should return undefined when no session ID found', () => {
            const attempt = {
                providerId: 'safehaven',
                providerResponse: { status: 'completed' },
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBeUndefined();
        });

        it('should return undefined when providerResponse is undefined', () => {
            const attempt = {
                providerId: 'safehaven',
            };

            const result = extractProviderSessionId(attempt);

            expect(result).toBeUndefined();
        });
    });

    describe('isSuccessStatus', () => {
        it('should return true for completed', () => {
            expect(isSuccessStatus('completed')).toBe(true);
            expect(isSuccessStatus('COMPLETED')).toBe(true);
            expect(isSuccessStatus(' Completed ')).toBe(true);
        });

        it('should return true for complete', () => {
            expect(isSuccessStatus('complete')).toBe(true);
        });

        it('should return true for success', () => {
            expect(isSuccessStatus('success')).toBe(true);
        });

        it('should return true for successful', () => {
            expect(isSuccessStatus('successful')).toBe(true);
        });

        it('should return false for non-success statuses', () => {
            expect(isSuccessStatus('failed')).toBe(false);
            expect(isSuccessStatus('pending')).toBe(false);
            expect(isSuccessStatus('processing')).toBe(false);
            expect(isSuccessStatus('verifying')).toBe(false);
        });
    });

    describe('extractSuccessfulSessions', () => {
        it('should extract successful sessions from transactions', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_1',
                    idempotentKey: 'idem_1',
                    status: 'complete',
                    transactionHash: '0xabc',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-111',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const sessions = extractSuccessfulSessions(transactions);

            expect(sessions).toHaveLength(1);
            expect(sessions[0].sessionId).toBe('SH-111');
            expect(sessions[0].providerId).toBe('safehaven');
        });

        it('should deduplicate sessions with same sessionId', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_1',
                    idempotentKey: 'idem_1',
                    status: 'complete',
                    transactionHash: '0xabc',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-SAME',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-SAME', // Duplicate
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const sessions = extractSuccessfulSessions(transactions);

            expect(sessions).toHaveLength(1);
        });

        it('should skip failed attempts', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_1',
                    idempotentKey: 'idem_1',
                    status: 'failed',
                    transactionHash: '0xabc',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-FAILED',
                            status: 'failed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const sessions = extractSuccessfulSessions(transactions);

            expect(sessions).toHaveLength(0);
        });
    });

    describe('detectDualRail', () => {
        it('should detect dual-rail when ≥2 distinct successful sessions exist', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_1',
                    idempotentKey: 'idem_dual',
                    status: 'complete',
                    transactionHash: '0xabc',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-FIRST',
                            status: 'completed',
                            attemptedAt: new Date('2026-09-15T10:00:00Z'),
                        },
                    ],
                    createdAt: new Date(),
                },
                {
                    transactionId: 'tx_2',
                    idempotentKey: 'idem_dual',
                    status: 'complete',
                    transactionHash: '0xabc',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-SECOND', // Different session!
                            status: 'completed',
                            attemptedAt: new Date('2026-09-15T10:01:00Z'),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const result = detectDualRail('idem_dual', transactions);

            expect(result.detected).toBe(true);
            expect(result.exceptionType).toBe('dual_rail_success');
            expect(result.successfulSessions).toHaveLength(2);
            expect(result.reason).toContain('2 distinct');
        });

        it('should detect dual-rail even when residual = $0 (user_a-class)', () => {
            // Both payouts completed successfully - residual would be $0 because
            // both are "explained" by cash outflows. But it's still a double-payout!
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_user_a_1',
                    idempotentKey: 'user_a_idem',
                    status: 'complete',
                    transactionHash: '0xuser_a',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-user_a-1',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
                {
                    transactionId: 'tx_user_a_2',
                    idempotentKey: 'user_a_idem',
                    status: 'complete',
                    transactionHash: '0xuser_a',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [
                        {
                            providerId: 'palmpay',
                            providerResponse: { orderNo: 'PP-user_a-2' },
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const result = detectDualRail('user_a_idem', transactions);

            // Dual-rail must fire even though both payouts "explain" cash movements
            expect(result.detected).toBe(true);
            expect(result.exceptionType).toBe('dual_rail_success');
            expect(result.successfulSessions.map((s) => s.sessionId).sort()).toEqual(
                ['PP-user_a-2', 'SH-user_a-1'].sort()
            );
        });

        it('should NOT detect dual-rail with only one successful session', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_single',
                    idempotentKey: 'single_idem',
                    status: 'complete',
                    transactionHash: '0xsingle',
                    usdAmount: 50,
                    localAmount: 75000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-SINGLE',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const result = detectDualRail('single_idem', transactions);

            expect(result.detected).toBe(false);
            expect(result.exceptionType).toBeNull();
            expect(result.reason).toContain('Only 1');
        });

        it('should NOT detect dual-rail with no successful sessions', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_failed',
                    idempotentKey: 'failed_idem',
                    status: 'failed',
                    transactionHash: '0xfailed',
                    usdAmount: 50,
                    localAmount: 75000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            status: 'failed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const result = detectDualRail('failed_idem', transactions);

            expect(result.detected).toBe(false);
            expect(result.reason).toContain('No successful sessions');
        });

        it('should detect dual-rail with normalized :dup: key', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_dup_1',
                    idempotentKey: 'duptest:dup:1',
                    status: 'complete',
                    transactionHash: '0xdup',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [
                        {
                            providerId: 'safehaven',
                            providerTransactionId: 'SH-DUP-1',
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
                {
                    transactionId: 'tx_dup_2',
                    idempotentKey: 'duptest:dup:2',
                    status: 'complete',
                    transactionHash: '0xdup',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [
                        {
                            providerId: 'palmpay',
                            providerResponse: { orderNo: 'PP-DUP-2' },
                            status: 'completed',
                            attemptedAt: new Date(),
                        },
                    ],
                    createdAt: new Date(),
                },
            ];

            const result = detectDualRail('duptest:dup:1', transactions);

            expect(result.detected).toBe(true);
            expect(result.idempotentKey.hadDupMarker).toBe(true);
        });
    });

    describe('groupTransactionsByNormalizedKey', () => {
        it('should group transactions by normalized key', () => {
            const transactions: PayoutTransactionForDualRail[] = [
                {
                    transactionId: 'tx_1',
                    idempotentKey: 'ABC123',
                    status: 'complete',
                    transactionHash: '0x1',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [],
                    createdAt: new Date(),
                },
                {
                    transactionId: 'tx_2',
                    idempotentKey: 'abc123:dup:', // Same after normalization
                    status: 'complete',
                    transactionHash: '0x1',
                    usdAmount: 100,
                    localAmount: 150000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'palmpay',
                    providerAttempts: [],
                    createdAt: new Date(),
                },
                {
                    transactionId: 'tx_3',
                    idempotentKey: 'different',
                    status: 'complete',
                    transactionHash: '0x2',
                    usdAmount: 50,
                    localAmount: 75000,
                    localCurrencySymbol: 'NGN',
                    currentProvider: 'safehaven',
                    providerAttempts: [],
                    createdAt: new Date(),
                },
            ];

            const grouped = groupTransactionsByNormalizedKey(transactions);

            expect(grouped.size).toBe(2);
            expect(grouped.get('abc123')?.length).toBe(2);
            expect(grouped.get('different')?.length).toBe(1);
        });
    });

    describe('batchDetectDualRail', () => {
        it('should return only detected dual-rail cases', () => {
            const singleTx: PayoutTransactionForDualRail = {
                transactionId: 'tx_single',
                idempotentKey: 'single',
                status: 'complete',
                transactionHash: '0xs',
                usdAmount: 50,
                localAmount: 75000,
                localCurrencySymbol: 'NGN',
                currentProvider: 'safehaven',
                providerAttempts: [
                    {
                        providerId: 'safehaven',
                        providerTransactionId: 'SH-SINGLE',
                        status: 'completed',
                        attemptedAt: new Date(),
                    },
                ],
                createdAt: new Date(),
            };

            const dualTx1: PayoutTransactionForDualRail = {
                transactionId: 'tx_dual_1',
                idempotentKey: 'dual',
                status: 'complete',
                transactionHash: '0xd',
                usdAmount: 100,
                localAmount: 150000,
                localCurrencySymbol: 'NGN',
                currentProvider: 'safehaven',
                providerAttempts: [
                    {
                        providerId: 'safehaven',
                        providerTransactionId: 'SH-DUAL-1',
                        status: 'completed',
                        attemptedAt: new Date(),
                    },
                ],
                createdAt: new Date(),
            };

            const dualTx2: PayoutTransactionForDualRail = {
                transactionId: 'tx_dual_2',
                idempotentKey: 'dual',
                status: 'complete',
                transactionHash: '0xd',
                usdAmount: 100,
                localAmount: 150000,
                localCurrencySymbol: 'NGN',
                currentProvider: 'palmpay',
                providerAttempts: [
                    {
                        providerId: 'palmpay',
                        providerResponse: { orderNo: 'PP-DUAL-2' },
                        status: 'completed',
                        attemptedAt: new Date(),
                    },
                ],
                createdAt: new Date(),
            };

            const transactionsByKey = new Map<string, PayoutTransactionForDualRail[]>();
            transactionsByKey.set('single', [singleTx]);
            transactionsByKey.set('dual', [dualTx1, dualTx2]);

            const results = batchDetectDualRail(transactionsByKey);

            expect(results).toHaveLength(1);
            expect(results[0].idempotentKey.normalized).toBe('dual');
        });
    });

    describe('createDualRailException', () => {
        it('should create exception with correct fields', () => {
            const detection: ReturnType<typeof detectDualRail> = {
                detected: true,
                idempotentKey: {
                    original: 'test_key',
                    normalized: 'test_key',
                    hadDupMarker: false,
                    hadRetryMarker: false,
                },
                successfulSessions: [
                    {
                        providerId: 'safehaven',
                        sessionId: 'SH-1',
                        status: 'completed',
                        amount: 150000,
                        currency: 'NGN',
                        timestamp: new Date(),
                    },
                    {
                        providerId: 'palmpay',
                        sessionId: 'PP-1',
                        status: 'completed',
                        amount: 150000,
                        currency: 'NGN',
                        timestamp: new Date(),
                    },
                ],
                reason: 'Test',
                residualUsd: 100,
                exceptionType: 'dual_rail_success',
            };

            const exception = createDualRailException(detection, '2026-09-15', ['tx_1', 'tx_2']);

            expect(exception.type).toBe('dual_rail_success');
            expect(exception.reconDate).toBe('2026-09-15');
            expect(exception.idempotentKey).toBe('test_key');
            expect(exception.providerSessionIds).toEqual(['SH-1', 'PP-1']);
            expect(exception.linkedEventIds).toEqual(['tx_1', 'tx_2']);
            expect(exception.status).toBe('open');
            expect(exception.amountNative).toBe(300000); // Sum of both sessions
        });
    });

    describe('SafeHaven/user_a-class golden fixture', () => {
        /**
         * Golden test fixture based on Audit Tier A / SafeHaven overpays.
         *
         * Scenario: 12 Sep 2026 index case
         * - One crypto debit (user pays once)
         * - Two fiat rows completed (double payment)
         * - Two distinct SafeHaven sessions in Completed status
         * - Amount: ₦3,604 (~$2.40)
         *
         * Residual = $0 because both cash outflows "explain" treasury movement.
         * But dual_rail_success must STILL fire.
         */
        it('should detect SafeHaven double-payout (user_a-class) even at residual $0', () => {
            const reconDate = '2026-09-12';
            const cryptoTxHash = '0xuser_a_CRYPTO_DEBIT_HASH';
            const idempotentKey = 'user_a_safehaven_3604_ngn';

            // First SafeHaven attempt - marked Processing, stored sessionId only in rawResponse
            // (This is the user_a bug pattern)
            const firstAttempt = {
                providerId: 'safehaven',
                // No providerTransactionId! Only in rawResponse
                providerResponse: {
                    sessionId: 'SH-user_a-SESSION-1',
                    status: 'Processing',
                    amount: 3604,
                },
                status: 'completed', // Eventually marked complete
                attemptedAt: new Date('2026-09-12T14:30:00Z'),
            };

            // Second SafeHaven attempt - retry that also completed
            const secondAttempt = {
                providerId: 'safehaven',
                providerResponse: {
                    sessionId: 'SH-user_a-SESSION-2', // DIFFERENT session!
                    status: 'Completed',
                    amount: 3604,
                },
                status: 'completed',
                attemptedAt: new Date('2026-09-12T14:35:00Z'),
            };

            const transaction1: PayoutTransactionForDualRail = {
                transactionId: 'tx_user_a_1',
                idempotentKey,
                status: 'complete',
                transactionHash: cryptoTxHash,
                usdAmount: 2.4,
                localAmount: 3604,
                localCurrencySymbol: 'NGN',
                currentProvider: 'safehaven',
                providerAttempts: [firstAttempt],
                createdAt: new Date('2026-09-12T14:30:00Z'),
            };

            const transaction2: PayoutTransactionForDualRail = {
                transactionId: 'tx_user_a_2',
                idempotentKey: `${idempotentKey}:dup:`, // Retry with :dup: marker
                status: 'complete',
                transactionHash: cryptoTxHash,
                usdAmount: 2.4,
                localAmount: 3604,
                localCurrencySymbol: 'NGN',
                currentProvider: 'safehaven',
                providerAttempts: [secondAttempt],
                createdAt: new Date('2026-09-12T14:35:00Z'),
            };

            // Group by normalized key (strips :dup:)
            const grouped = groupTransactionsByNormalizedKey([transaction1, transaction2]);

            expect(grouped.size).toBe(1);
            expect(grouped.get(idempotentKey.toLowerCase())).toHaveLength(2);

            // Detect dual-rail
            const result = detectDualRail(
                idempotentKey,
                grouped.get(idempotentKey.toLowerCase())!
            );

            // CRITICAL ASSERTIONS (user_a-class detection)
            expect(result.detected).toBe(true);
            expect(result.exceptionType).toBe('dual_rail_success');
            expect(result.successfulSessions).toHaveLength(2);

            // Both sessions should be extracted even though first had sessionId only in rawResponse
            const sessionIds = result.successfulSessions.map((s) => s.sessionId).sort();
            expect(sessionIds).toEqual(
                ['SH-user_a-SESSION-1', 'SH-user_a-SESSION-2'].sort()
            );

            // Detection must work even though USD residual would be $0
            // (Both payouts "explain" cash outflows, so bridge math ties)
            expect(result.reason).toContain('distinct successful provider sessions');

            // Create exception
            const exception = createDualRailException(result, reconDate, [
                transaction1.transactionId,
                transaction2.transactionId,
            ]);

            expect(exception.type).toBe('dual_rail_success');
            expect(exception.amountNative).toBe(3604 * 2); // Double payment
            expect(exception.asset).toBe('NGN');
            expect(exception.idempotentKey).toBe(idempotentKey);
            expect(exception.providerSessionIds).toHaveLength(2);
            expect(exception.status).toBe('open');
        });

        it('should detect PalmPay double-payout with orderNo extraction', () => {
            const idempotentKey = 'palmpay_double_6000_ngn';

            const tx1: PayoutTransactionForDualRail = {
                transactionId: 'tx_pp_1',
                idempotentKey,
                status: 'complete',
                transactionHash: '0xPP_CRYPTO',
                usdAmount: 4,
                localAmount: 6000,
                localCurrencySymbol: 'NGN',
                currentProvider: 'palmpay',
                providerAttempts: [
                    {
                        providerId: 'palmpay',
                        providerResponse: { orderNo: 'PP-ORDER-FIRST' },
                        status: 'success',
                        attemptedAt: new Date(),
                    },
                ],
                createdAt: new Date(),
            };

            const tx2: PayoutTransactionForDualRail = {
                transactionId: 'tx_pp_2',
                idempotentKey: `${idempotentKey}_retry`,
                status: 'complete',
                transactionHash: '0xPP_CRYPTO',
                usdAmount: 4,
                localAmount: 6000,
                localCurrencySymbol: 'NGN',
                currentProvider: 'palmpay',
                providerAttempts: [
                    {
                        providerId: 'palmpay',
                        providerResponse: { orderNo: 'PP-ORDER-SECOND' },
                        status: 'successful',
                        attemptedAt: new Date(),
                    },
                ],
                createdAt: new Date(),
            };

            const grouped = groupTransactionsByNormalizedKey([tx1, tx2]);
            const result = detectDualRail(idempotentKey, grouped.get(idempotentKey)!);

            expect(result.detected).toBe(true);
            expect(result.idempotentKey.hadRetryMarker).toBe(false); // Original key has no marker
            expect(result.successfulSessions.map((s) => s.sessionId).sort()).toEqual(
                ['PP-ORDER-FIRST', 'PP-ORDER-SECOND'].sort()
            );
        });
    });
});
