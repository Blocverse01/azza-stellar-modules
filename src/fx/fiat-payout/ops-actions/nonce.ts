import redis from '@/cache/redis';

export const OPS_ACTION_NONCE_TTL_SECONDS = 120;
export const OPS_ACTION_NONCE_KEY_PREFIX = 'ops-action:nonce:';

export type OpsActionNonceStore = {
    consume(nonce: string): Promise<'ok' | 'reused'>;
};

export function opsActionNonceKey(nonce: string): string {
    return `${OPS_ACTION_NONCE_KEY_PREFIX}${nonce}`;
}

export const redisOpsActionNonceStore: OpsActionNonceStore = {
    async consume(nonce) {
        const result = await redis.set(
            opsActionNonceKey(nonce),
            '1',
            'EX',
            OPS_ACTION_NONCE_TTL_SECONDS,
            'NX'
        );
        return result === 'OK' ? 'ok' : 'reused';
    },
};

export function inMemoryOpsActionNonceStore(): OpsActionNonceStore {
    const used = new Set<string>();
    return {
        async consume(nonce) {
            if (used.has(nonce)) return 'reused';
            used.add(nonce);
            return 'ok';
        },
    };
}
