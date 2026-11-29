import redis from '@/cache/redis';
import { z } from 'zod';

const schema = z.discriminatedUnion('stage', [
    z.object({ stage: z.literal('exploring'), amountUsdc: z.string().optional() }),
    z.object({ stage: z.literal('quoted'), operationId: z.string().uuid() }),
]);
export type SavingsSession = z.infer<typeof schema>;
const key = (userId: string) => `azza-savings-journey:${userId}`;
export const setSavingsSession = (userId: string, session: SavingsSession) =>
    redis.setex(key(userId), 600, JSON.stringify(schema.parse(session)));
export const clearSavingsSession = (userId: string) => redis.del(key(userId));
export const getSavingsSession = async (userId: string): Promise<SavingsSession | null> => {
    const data = await redis.get(key(userId));
    if (!data) return null;
    try {
        return schema.parse(JSON.parse(data));
    } catch {
        return null;
    }
};
