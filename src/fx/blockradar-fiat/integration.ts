import { Layer } from 'effect';
import redis from '@/cache/redis';
import {
    getBlockradarCustomerId,
    getOnboardingCase,
} from '@/app/Blockradar/customers/customerStore';
import { KYC_FEATURE, KYC_PROVIDER } from '@/app/Blockradar/customers/kycService';
import { getBlockradarFiatWithdrawClient } from './BlockradarFiatWithdrawClient';
import { BlockradarFiatDeps } from './payout';

const notFoundKey = (transactionId: string) => `blockradar-fiat:not-found:${transactionId}`;

export const BlockradarFiatDepsLive = Layer.sync(BlockradarFiatDeps, () => ({
    client: getBlockradarFiatWithdrawClient(),
    getCustomerId: getBlockradarCustomerId,
    isKycApproved: async (userId: string) =>
        (await getOnboardingCase(userId, KYC_PROVIDER, KYC_FEATURE))?.status === 'approved',
    recordNotFound: async (transactionId: string, at: Date) => {
        const key = notFoundKey(transactionId);
        await redis.rpush(key, at.toISOString());
        await redis.ltrim(key, -10, -1);
        await redis.expire(key, 2 * 24 * 3600);
        return redis.lrange(key, 0, -1);
    },
    clearNotFound: async (transactionId: string) => {
        await redis.del(notFoundKey(transactionId));
    },
}));
