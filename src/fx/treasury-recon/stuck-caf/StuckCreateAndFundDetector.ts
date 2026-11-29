/**
 * Stuck Create-and-Fund Detector — SE-TR-10
 *
 * Detects stuck create-and-fund transactions where wallet debit succeeded but
 * card creation/funding did not complete:
 * - wallet_debit_tx_hash present (treasury was impacted)
 * - card_id null OR status !== 'completed'
 *
 * These are open items / exceptions for treasury recon.
 * Reference: PRD §11 orphan_stuck_create_fund exception type.
 */

import { Effect } from 'effect';
import { TreasuryException, TreasuryExceptionType } from '../types';

/**
 * Create-and-fund transaction status for stuck detection.
 */
export type CreateAndFundStatus =
    | 'pending_debit'
    | 'card_created'
    | 'pending_allocate'
    | 'completed'
    | 'failed';

/**
 * Minimal shape of a create-and-fund transaction for stuck detection.
 */
export interface CreateAndFundTransactionForDetection {
    id: string;
    userId: string;
    cardId: string | null;
    idempotencyKey: string;
    status: CreateAndFundStatus;
    usdFace: string;
    feeUsd: string;
    loadsCardUsd: string;
    sourceToken: string;
    sourceNetwork: string;
    sourceAmount: string;
    walletDebitTxHash: string | null;
    walletDebitConfirmedAt: string | null;
    replenishTxHash: string | null;
    nuvionTransferId: string | null;
    errorMessage: string | null;
    createdAt: string;
    updatedAt: string;
}

/**
 * Stuck create-and-fund detection result.
 */
export interface StuckCreateAndFundDetectionResult {
    detected: boolean;
    transactionId: string;
    stuckPhase: 'pre_card' | 'post_card_pre_allocate' | 'post_allocate' | null;
    walletDebitUsd: number;
    reason: string;
    exceptionType: TreasuryExceptionType | null;
}

/**
 * Detect if a create-and-fund transaction is stuck with treasury impact.
 *
 * Stuck conditions (wallet debit succeeded but flow incomplete):
 * 1. pre_card: wallet debited, no card yet (card_id null, status pending_debit)
 * 2. post_card_pre_allocate: card created but allocation not started (status card_created)
 * 3. post_allocate: allocation pending but not completed (status pending_allocate)
 *
 * NOT stuck:
 * - status === 'completed' (successful)
 * - status === 'failed' AND no wallet debit (no treasury impact)
 * - wallet_debit_tx_hash === null (user not charged yet)
 */
export const detectStuckCreateAndFund = (
    tx: CreateAndFundTransactionForDetection
): StuckCreateAndFundDetectionResult => {
    const baseResult = {
        transactionId: tx.id,
        walletDebitUsd: parseFloat(tx.usdFace) + (parseFloat(tx.feeUsd) || 0),
    };

    if (tx.status === 'completed') {
        return {
            ...baseResult,
            detected: false,
            stuckPhase: null,
            reason: 'Transaction completed successfully',
            exceptionType: null,
        };
    }

    if (!tx.walletDebitTxHash) {
        return {
            ...baseResult,
            detected: false,
            stuckPhase: null,
            walletDebitUsd: 0,
            reason: 'No wallet debit - user not charged, no treasury impact',
            exceptionType: null,
        };
    }

    if (tx.status === 'pending_debit' && tx.cardId === null) {
        return {
            ...baseResult,
            detected: true,
            stuckPhase: 'pre_card',
            reason:
                'Wallet debited but card not created - stuck at pre_card phase. ' +
                'Treasury impacted, user charged, no card provisioned.',
            exceptionType: 'orphan_stuck_create_fund',
        };
    }

    if (tx.status === 'card_created') {
        return {
            ...baseResult,
            detected: true,
            stuckPhase: 'post_card_pre_allocate',
            reason:
                'Card created but allocation not started - stuck at post_card_pre_allocate phase. ' +
                'Card exists but unfunded/frozen.',
            exceptionType: 'orphan_stuck_create_fund',
        };
    }

    if (tx.status === 'pending_allocate') {
        return {
            ...baseResult,
            detected: true,
            stuckPhase: 'post_allocate',
            reason:
                'Allocation in progress but not completed - stuck at post_allocate phase. ' +
                'Nuvion float replenished but book transfer or waterfall incomplete.',
            exceptionType: 'orphan_stuck_create_fund',
        };
    }

    if (tx.status === 'failed' && tx.walletDebitTxHash) {
        return {
            ...baseResult,
            detected: true,
            stuckPhase: tx.cardId ? 'post_card_pre_allocate' : 'pre_card',
            reason:
                'Transaction failed after wallet debit - requires investigation and possible refund. ' +
                (tx.errorMessage ? `Error: ${tx.errorMessage}` : 'No error message.'),
            exceptionType: 'orphan_stuck_create_fund',
        };
    }

    return {
        ...baseResult,
        detected: false,
        stuckPhase: null,
        reason: 'Status not recognized as stuck pattern',
        exceptionType: null,
    };
};

/**
 * Create a treasury exception for a stuck create-and-fund transaction.
 */
export const createStuckCafException = (
    detection: StuckCreateAndFundDetectionResult,
    tx: CreateAndFundTransactionForDetection,
    reconDate: string
): TreasuryException => {
    const now = new Date();

    return {
        id: `stuck_caf_${tx.id}_${Date.now()}`,
        reconDate,
        type: 'orphan_stuck_create_fund',
        amountNative: detection.walletDebitUsd,
        asset: 'USD',
        amountUsd: detection.walletDebitUsd,
        venues: ['nuvion_card_program', tx.sourceNetwork],
        idempotentKey: tx.idempotencyKey,
        rail: 'nuvion_card',
        linkedEventIds: [tx.id, tx.walletDebitTxHash ?? ''].filter(Boolean),
        status: 'open',
        createdAt: now,
        updatedAt: now,
    };
};

/**
 * Batch detect stuck create-and-fund transactions.
 */
export const batchDetectStuckCaf = (
    transactions: CreateAndFundTransactionForDetection[]
): StuckCreateAndFundDetectionResult[] => {
    const results: StuckCreateAndFundDetectionResult[] = [];

    for (const tx of transactions) {
        const detection = detectStuckCreateAndFund(tx);
        if (detection.detected) {
            results.push(detection);
        }
    }

    return results;
};

export class StuckCreateAndFundDetector extends Effect.Service<StuckCreateAndFundDetector>()(
    'fx/treasury-recon/StuckCreateAndFundDetector',
    {
        effect: Effect.gen(function* () {
            return {
                detectStuckCreateAndFund,
                createStuckCafException,
                batchDetectStuckCaf,
            };
        }),
    }
) {}
