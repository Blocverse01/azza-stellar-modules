import { queues } from '@/background-processing/queues';
import type { SavingsQueueStage } from '@/fx/savings/shared/types';

const queueByStage = {
    'source-debit': queues.savingsSourceDebit,
    readiness: queues.savingsReadiness,
    'stellar-credit': queues.savingsStellarCredit,
    stake: queues.savingsStake,
    'withdrawal-liquidity': queues.savingsWithdrawalLiquidity,
    unstake: queues.savingsUnstake,
    'withdrawal-fee': queues.savingsWithdrawalFee,
    'withdrawal-sweep': queues.savingsWithdrawalSweep,
    'withdrawal-payout': queues.savingsWithdrawalPayout,
} as const;

export const SAVINGS_READINESS_RECHECK_DELAY_MS = 30_000;
export const SAVINGS_WITHDRAWAL_LIQUIDITY_RECHECK_DELAY_MS = 5 * 60_000;

export const enqueueSavingsStage = async (
    stage: SavingsQueueStage,
    operationId: string,
    attemptIndex: number,
    options: { delayMs?: number } = {}
) =>
    queueByStage[stage].add(
        stage,
        { operationId, attemptIndex },
        {
            jobId: `savings-${stage}-${operationId}-${attemptIndex}`,
            ...(stage === 'readiness'
                ? {
                      attempts: 20,
                      backoff: {
                          type: 'fixed' as const,
                          delay: SAVINGS_READINESS_RECHECK_DELAY_MS,
                      },
                  }
                : stage === 'withdrawal-liquidity'
                  ? {
                        attempts: 3,
                        backoff: {
                            type: 'fixed' as const,
                            delay: 30_000,
                        },
                    }
                  : {}),
            ...(options.delayMs === undefined ? {} : { delay: options.delayMs }),
        }
    );
