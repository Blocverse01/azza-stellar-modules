import { createHash, randomBytes } from 'crypto';
import redis from '@/cache/redis';
import env from '@/constants/env';
import { SavingsUnavailableError } from '@/fx/savings/shared/errors';

const historyOrigin = () => {
    try {
        const url = new URL(env.PARTNER_DASHBOARD_BASE_URL);
        if (
            url.username ||
            url.password ||
            (url.protocol !== 'https:' &&
                !(
                    env.NODE_ENV !== 'production' &&
                    url.protocol === 'http:' &&
                    ['localhost', '127.0.0.1'].includes(url.hostname)
                ))
        )
            throw new Error('Invalid web origin');
        return new URL('/s', url.origin);
    } catch {
        throw new SavingsUnavailableError({
            message: 'The savings history page is temporarily unavailable. Please try again later.',
        });
    }
};

const HISTORY_TTL_SECONDS = 15 * 60;
const tokenKey = (token: string) =>
    `savings-history-link:${createHash('sha256').update(token).digest('hex')}`;

export const getSavingsHistoryLink = async (userId: string) => {
    const url = historyOrigin();
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + HISTORY_TTL_SECONDS * 1000).toISOString();
    await redis.setex(
        tokenKey(token),
        HISTORY_TTL_SECONDS,
        JSON.stringify({ userId, expiresAt, poolId: env.BLEND_POOL_ID })
    );
    // A fragment keeps the bearer token out of access logs and Referer headers.
    url.hash = token;
    return url.toString();
};

export const resolveSavingsHistoryToken = async (
    token: unknown
): Promise<{ userId: string; expiresAt: string } | null> => {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
    const raw = await redis.get(tokenKey(token));
    if (!raw) return null;
    try {
        const data = JSON.parse(raw);
        if (
            typeof data.userId !== 'string' ||
            typeof data.expiresAt !== 'string' ||
            !Number.isFinite(Date.parse(data.expiresAt)) ||
            Date.parse(data.expiresAt) <= Date.now() ||
            data.poolId !== env.BLEND_POOL_ID
        )
            return null;
        return { userId: data.userId, expiresAt: data.expiresAt };
    } catch {
        return null;
    }
};
