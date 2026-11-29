export type WithdrawalLiquidityTimeoutInput = {
    withdrawalId: string;
    userId: string;
    status: string;
    liquidityDeadlineAt: string | null;
};

export type WithdrawalLiquidityTimeoutDependencies = {
    expireWithdrawal: (withdrawalId: string) => Promise<unknown | null>;
};

/**
 * Isolates the one-hour liquidity deadline so the cancellation, lease-release
 * call, and one-shot notification contract can be tested without loading the
 * Blend SDK or starting BullMQ workers.
 */
export const handleWithdrawalLiquidityTimeout = async (
    input: WithdrawalLiquidityTimeoutInput,
    dependencies: WithdrawalLiquidityTimeoutDependencies,
    nowMs = Date.now()
) => {
    if (input.status !== 'liquidity_pending') return null;
    if (input.liquidityDeadlineAt && new Date(input.liquidityDeadlineAt).getTime() > nowMs) {
        return null;
    }

    const expired = await dependencies.expireWithdrawal(input.withdrawalId);
    return expired
        ? {
              cancelled: true,
              notificationWithdrawalId: input.withdrawalId,
              terminalNotification: {
                  userId: input.userId,
                  text: 'pool liquidity did not recover within one hour. Your withdrawal was cancelled and your funds remain in savings.',
              },
          }
        : { skipped: true };
};
