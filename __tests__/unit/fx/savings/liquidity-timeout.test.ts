import { handleWithdrawalLiquidityTimeout } from '@/fx/savings/queue/liquidity-timeout';

describe('Azza Savings withdrawal liquidity timeout', () => {
    const now = Date.parse('2026-09-07T12:00:00.000Z');

    it('cancels an expired liquidity wait and returns exactly one user notification', async () => {
        const expireWithdrawal = jest.fn().mockResolvedValue({ status: 'cancelled' });

        const result = await handleWithdrawalLiquidityTimeout(
            {
                withdrawalId: 'withdrawal-1',
                userId: 'user-1',
                status: 'liquidity_pending',
                liquidityDeadlineAt: '2026-09-07T11:59:59.000Z',
            },
            { expireWithdrawal },
            now
        );

        expect(expireWithdrawal).toHaveBeenCalledTimes(1);
        expect(expireWithdrawal).toHaveBeenCalledWith('withdrawal-1');
        expect(result).toEqual({
            cancelled: true,
            notificationWithdrawalId: 'withdrawal-1',
            terminalNotification: {
                userId: 'user-1',
                text: expect.stringMatching(/did not recover within one hour/i),
            },
        });
    });

    it('does not cancel before the deadline', async () => {
        const expireWithdrawal = jest.fn();

        await expect(
            handleWithdrawalLiquidityTimeout(
                {
                    withdrawalId: 'withdrawal-2',
                    userId: 'user-1',
                    status: 'liquidity_pending',
                    liquidityDeadlineAt: '2026-09-07T12:00:01.000Z',
                },
                { expireWithdrawal },
                now
            )
        ).resolves.toBeNull();
        expect(expireWithdrawal).not.toHaveBeenCalled();
    });

    it('never cancels a submitted withdrawal after it leaves liquidity_pending', async () => {
        const expireWithdrawal = jest.fn();

        await expect(
            handleWithdrawalLiquidityTimeout(
                {
                    withdrawalId: 'withdrawal-3',
                    userId: 'user-1',
                    status: 'unstake_pending',
                    liquidityDeadlineAt: '2026-09-07T11:00:00.000Z',
                },
                { expireWithdrawal },
                now
            )
        ).resolves.toBeNull();
        expect(expireWithdrawal).not.toHaveBeenCalled();
    });

    it('does not emit another notification after another worker already cancelled it', async () => {
        const expireWithdrawal = jest.fn().mockResolvedValue(null);

        await expect(
            handleWithdrawalLiquidityTimeout(
                {
                    withdrawalId: 'withdrawal-4',
                    userId: 'user-1',
                    status: 'liquidity_pending',
                    liquidityDeadlineAt: null,
                },
                { expireWithdrawal },
                now
            )
        ).resolves.toEqual({ skipped: true });
    });
});
