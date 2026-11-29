/**
 * Dual-Rail Detector — SE-TR-8
 *
 * Detects dual-rail success patterns: same durable idempotent_key (normalized) OR
 * same base crypto hash AND ≥2 distinct provider sessionIds/orderNos in Completed/success.
 *
 * Fires even if residual = $0 (user_a-class detection). Same-day SLA.
 * Reference: Audit Tier A / SafeHaven overpays.
 */

import { Effect } from 'effect';
import {
    DualRailDetectionResult,
    NormalizedIdempotentKey,
    PayoutTransactionForDualRail,
    ProviderSession,
    TreasuryException,
} from '../types';
import {
    DUAL_RAIL_MIN_SUCCESS_SESSIONS,
    IDEMPOTENT_KEY_STRIP_PATTERNS,
    SUCCESS_STATUSES,
} from '../constants';

/**
 * Normalize an idempotent key by stripping retry/duplicate markers.
 * This ensures :dup: and _retry variants map to the same economic unit.
 */
export const normalizeIdempotentKey = (key: string): NormalizedIdempotentKey => {
    let normalized = key;
    let hadDupMarker = false;
    let hadRetryMarker = false;

    for (const pattern of IDEMPOTENT_KEY_STRIP_PATTERNS) {
        const before = normalized;
        normalized = normalized.replace(pattern, '');

        if (before !== normalized) {
            if (pattern.source.includes('dup')) {
                hadDupMarker = true;
            }
            if (pattern.source.includes('retry')) {
                hadRetryMarker = true;
            }
        }
    }

    return {
        original: key,
        normalized: normalized.toLowerCase().trim(),
        hadDupMarker,
        hadRetryMarker,
    };
};

/**
 * Extract provider session ID from a provider attempt.
 * Checks both explicit providerTransactionId AND rawResponse for embedded session IDs.
 * This covers the user_a bug where SafeHaven sessionId was only stored in rawResponse.
 */
export const extractProviderSessionId = (attempt: {
    providerId: string;
    providerTransactionId?: string;
    providerResponse?: unknown;
}): string | undefined => {
    if (attempt.providerTransactionId) {
        return attempt.providerTransactionId;
    }

    const rawResponse = attempt.providerResponse as Record<string, unknown> | undefined;
    if (!rawResponse) return undefined;

    if (typeof rawResponse.sessionId === 'string' && rawResponse.sessionId) {
        return rawResponse.sessionId;
    }

    if (typeof rawResponse.orderNo === 'string' && rawResponse.orderNo) {
        return rawResponse.orderNo;
    }

    if (typeof rawResponse.order_no === 'string' && rawResponse.order_no) {
        return rawResponse.order_no;
    }

    if (typeof rawResponse.transferId === 'string' && rawResponse.transferId) {
        return rawResponse.transferId;
    }

    return undefined;
};

/**
 * Check if a status indicates successful completion.
 */
export const isSuccessStatus = (status: string): boolean => {
    const normalized = status.toLowerCase().trim();
    return SUCCESS_STATUSES.includes(normalized as any);
};

/**
 * Extract successful provider sessions from a list of transactions.
 */
export const extractSuccessfulSessions = (
    transactions: PayoutTransactionForDualRail[]
): ProviderSession[] => {
    const sessions: ProviderSession[] = [];
    const seenSessionIds = new Set<string>();

    for (const tx of transactions) {
        for (const attempt of tx.providerAttempts) {
            if (!isSuccessStatus(attempt.status)) {
                continue;
            }

            const sessionId = extractProviderSessionId(attempt);
            if (!sessionId) {
                continue;
            }

            if (seenSessionIds.has(sessionId)) {
                continue;
            }

            seenSessionIds.add(sessionId);

            sessions.push({
                providerId: attempt.providerId,
                sessionId,
                status: attempt.status.toLowerCase() as ProviderSession['status'],
                amount: tx.localAmount,
                currency: tx.localCurrencySymbol,
                timestamp: attempt.attemptedAt,
                rawResponse: attempt.providerResponse,
            });
        }

        if (
            tx.status === 'complete' &&
            tx.currentProvider &&
            !sessions.some((s) => s.providerId === tx.currentProvider)
        ) {
            const lastAttempt = tx.providerAttempts[tx.providerAttempts.length - 1];
            if (lastAttempt) {
                const sessionId = extractProviderSessionId(lastAttempt);
                if (sessionId && !seenSessionIds.has(sessionId)) {
                    seenSessionIds.add(sessionId);
                    sessions.push({
                        providerId: tx.currentProvider,
                        sessionId,
                        status: 'completed',
                        amount: tx.localAmount,
                        currency: tx.localCurrencySymbol,
                        timestamp: lastAttempt.attemptedAt,
                        rawResponse: lastAttempt.providerResponse,
                    });
                }
            }
        }
    }

    return sessions;
};

/**
 * Detect dual-rail success pattern for a set of transactions with the same idempotent key.
 *
 * Fires when:
 * - Same durable idempotent_key (normalized, strip :dup: / _retry)
 * - AND ≥2 distinct provider sessionIds/orderNos in Completed/success
 *
 * Returns detection result even if residual = $0.
 */
export const detectDualRail = (
    idempotentKey: string,
    transactions: PayoutTransactionForDualRail[]
): DualRailDetectionResult => {
    const normalizedKey = normalizeIdempotentKey(idempotentKey);

    if (transactions.length === 0) {
        return {
            detected: false,
            idempotentKey: normalizedKey,
            successfulSessions: [],
            reason: 'No transactions found',
            residualUsd: 0,
            exceptionType: null,
        };
    }

    const successfulSessions = extractSuccessfulSessions(transactions);

    const distinctSessionIds = new Set(successfulSessions.map((s) => s.sessionId));

    if (distinctSessionIds.size >= DUAL_RAIL_MIN_SUCCESS_SESSIONS) {
        const totalDisbursed = successfulSessions.reduce((sum, s) => sum + s.amount, 0);

        const intendedAmount = transactions[0]?.localAmount ?? 0;

        const residualUsd = transactions[0]?.usdAmount ?? 0;

        return {
            detected: true,
            idempotentKey: normalizedKey,
            successfulSessions,
            reason: `Dual-rail detected: ${distinctSessionIds.size} distinct successful provider sessions for same idempotent key`,
            residualUsd,
            exceptionType: 'dual_rail_success',
        };
    }

    return {
        detected: false,
        idempotentKey: normalizedKey,
        successfulSessions,
        reason:
            successfulSessions.length === 0
                ? 'No successful sessions found'
                : `Only ${distinctSessionIds.size} distinct session(s), need ≥${DUAL_RAIL_MIN_SUCCESS_SESSIONS}`,
        residualUsd: 0,
        exceptionType: null,
    };
};

/**
 * Create a treasury exception for dual-rail detection.
 */
export const createDualRailException = (
    detection: DualRailDetectionResult,
    reconDate: string,
    linkedEventIds: string[]
): TreasuryException => {
    const now = new Date();

    return {
        id: `dual_rail_${detection.idempotentKey.normalized}_${Date.now()}`,
        reconDate,
        type: 'dual_rail_success',
        amountNative: detection.successfulSessions.reduce((sum, s) => sum + s.amount, 0),
        asset: detection.successfulSessions[0]?.currency ?? 'NGN',
        amountUsd: detection.residualUsd,
        venues: [...new Set(detection.successfulSessions.map((s) => String(s.providerId)))],
        idempotentKey: detection.idempotentKey.original,
        providerSessionIds: detection.successfulSessions.map((s) => s.sessionId),
        rail: detection.successfulSessions[0]?.providerId?.toString(),
        linkedEventIds,
        status: 'open',
        createdAt: now,
        updatedAt: now,
    };
};

/**
 * Batch detect dual-rail patterns across multiple idempotent keys.
 */
export const batchDetectDualRail = (
    transactionsByKey: Map<string, PayoutTransactionForDualRail[]>
): DualRailDetectionResult[] => {
    const results: DualRailDetectionResult[] = [];

    for (const [key, transactions] of transactionsByKey) {
        const detection = detectDualRail(key, transactions);
        if (detection.detected) {
            results.push(detection);
        }
    }

    return results;
};

/**
 * Group transactions by normalized idempotent key.
 */
export const groupTransactionsByNormalizedKey = (
    transactions: PayoutTransactionForDualRail[]
): Map<string, PayoutTransactionForDualRail[]> => {
    const grouped = new Map<string, PayoutTransactionForDualRail[]>();

    for (const tx of transactions) {
        const normalizedKey = normalizeIdempotentKey(tx.idempotentKey).normalized;

        const existing = grouped.get(normalizedKey) ?? [];
        existing.push(tx);
        grouped.set(normalizedKey, existing);
    }

    return grouped;
};

export class DualRailDetector extends Effect.Service<DualRailDetector>()(
    'fx/treasury-recon/DualRailDetector',
    {
        effect: Effect.gen(function* () {
            return {
                normalizeIdempotentKey,
                extractProviderSessionId,
                extractSuccessfulSessions,
                detectDualRail,
                createDualRailException,
                batchDetectDualRail,
                groupTransactionsByNormalizedKey,
                isSuccessStatus,
            };
        }),
    }
) {}
