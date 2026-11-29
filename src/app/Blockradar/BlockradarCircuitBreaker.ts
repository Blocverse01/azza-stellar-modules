import redis from '@/cache/redis';
import logger from '@/resources/logger/logtail';

const CIRCUIT_OPEN_KEY = 'blockradar:circuit:open';
const FAILURE_COUNT_KEY = 'blockradar:circuit:failures';

const FAILURE_THRESHOLD = 5;
const CIRCUIT_OPEN_TTL_SECS = 30;
const FAILURE_WINDOW_TTL_SECS = 60;

export async function isCircuitOpen(): Promise<boolean> {
    return (await redis.exists(CIRCUIT_OPEN_KEY)) === 1;
}

export async function recordSuccess(): Promise<void> {
    await redis.del(FAILURE_COUNT_KEY);
}

export async function recordFailure(): Promise<void> {
    const count = await redis.incr(FAILURE_COUNT_KEY);

    if (count === 1) {
        await redis.expire(FAILURE_COUNT_KEY, FAILURE_WINDOW_TTL_SECS);
    }

    if (count >= FAILURE_THRESHOLD) {
        const alreadyOpen = await redis.exists(CIRCUIT_OPEN_KEY);
        if (!alreadyOpen) {
            void logger.error('Blockradar circuit breaker opened — sustained rate-limit failures', {
                consecutiveFailures: count,
                cooldownSecs: CIRCUIT_OPEN_TTL_SECS,
            });
            await redis.set(CIRCUIT_OPEN_KEY, '1', 'EX', CIRCUIT_OPEN_TTL_SECS);
        }
    }
}
