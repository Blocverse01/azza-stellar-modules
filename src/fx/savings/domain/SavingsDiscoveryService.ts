import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/db/drizzle';
import { savingsAccounts, savingsLedger, savingsWithdrawals } from '@/db/schema/savings';
import { poolPositionService } from './PoolPositionService';
import { assertSavingsNetworkEnabled } from './savings-network-policy';
import env from '@/constants/env';

// Read-only: no wallet balance, KYC, fee payer or deposit reservation is needed.
export const getSavingsApy = async () => {
    assertSavingsNetworkEnabled({
        environment: env.WEB3_ENVIRONMENT,
        mainnetEnabled: env.BLEND_SAVINGS_MAINNET_ENABLED,
    });
    return (await poolPositionService.readPool()).apy;
};

export const getSavingsActivity = async (userId: string) => {
    const [deposits, withdrawals] = await Promise.all([
        db
            .select({
                amount: savingsLedger.amountUsdc,
                status: savingsLedger.status,
                date: savingsLedger.createdAt,
            })
            .from(savingsLedger)
            .innerJoin(savingsAccounts, eq(savingsLedger.accountId, savingsAccounts.id))
            .where(
                and(
                    eq(savingsAccounts.userId, userId),
                    eq(savingsAccounts.poolId, env.BLEND_POOL_ID)
                )
            )
            .orderBy(desc(savingsLedger.createdAt))
            .limit(10),
        db
            .select({
                amount: savingsWithdrawals.amountUsdc,
                status: savingsWithdrawals.status,
                date: savingsWithdrawals.createdAt,
            })
            .from(savingsWithdrawals)
            .innerJoin(savingsAccounts, eq(savingsWithdrawals.accountId, savingsAccounts.id))
            .where(
                and(
                    eq(savingsAccounts.userId, userId),
                    eq(savingsAccounts.poolId, env.BLEND_POOL_ID)
                )
            )
            .orderBy(desc(savingsWithdrawals.createdAt))
            .limit(10),
    ]);
    return [
        ...deposits.map((row) => ({ ...row, type: 'Deposit' })),
        ...withdrawals.map((row) => ({ ...row, type: 'Withdrawal' })),
    ]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 10);
};
