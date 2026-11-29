import { randomUUID } from 'crypto';
import redis from '@/cache/redis';
import { z } from 'zod';
import { savingsLedgerService } from '@/fx/savings/domain/SavingsLedgerService';
import { confirmDeposit } from '@/fx/savings';
import { SavingsUnavailableError } from '@/fx/savings/shared/errors';

const key = (token: string) => `azza-savings-authorization:${token}`;
const authorizationSchema = z.object({
    userId: z.string(),
    operationId: z.string().uuid(),
    summary: z.string(),
});
const unavailable = () =>
    new SavingsUnavailableError({
        message: 'This savings authorization expired or is invalid. Request a new quote.',
    });

export const createSavingsAuthorization = async (userId: string, operationId: string) => {
    const row = await savingsLedgerService.getOperationForUser(operationId, userId);
    if (!row || row.operation.status !== 'awaiting_confirmation') throw unavailable();
    const ttl = Math.floor(
        (new Date(row.operation.confirmationExpiresAt).getTime() - Date.now()) / 1000
    );
    if (ttl <= 0) throw unavailable();
    const summary = `Save ${row.operation.amountUsdc} USDC from ${row.operation.sourceChain}. Fees: up to ${row.operation.maxFeeUsdc} USDC, added to the amount saved.`;
    const token = randomUUID();
    await redis.setex(
        key(token),
        Math.min(ttl, 600),
        JSON.stringify({ userId, operationId, summary })
    );
    return { token, summary };
};

export const getSavingsAuthorization = async (token: string, userId: string) => {
    if (!z.string().uuid().safeParse(token).success) throw unavailable();
    const raw = await redis.get(key(token));
    if (!raw) throw unavailable();
    const authorization = authorizationSchema.parse(JSON.parse(raw));
    if (authorization.userId !== userId) throw unavailable();
    return authorization;
};

export const confirmAuthorizedSavingsDeposit = async (token: string, userId: string) => {
    const authorization = await getSavingsAuthorization(token, userId);
    // The immutable server-side operation determines amount, source and fee limit.
    // confirmDeposit checks ownership, expiry and idempotency again.
    return confirmDeposit({ userId, operationId: authorization.operationId });
};

export const savingsPinLocked = async (userId: string) =>
    Number(await redis.get(`azza-savings-pin-attempts:${userId}`)) >= 5;
export const recordSavingsPinFailure = async (userId: string) => {
    await redis.eval(
        "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], 900) end; return n",
        1,
        `azza-savings-pin-attempts:${userId}`
    );
};
export const clearSavingsPinFailures = (userId: string) =>
    redis.del(`azza-savings-pin-attempts:${userId}`);
