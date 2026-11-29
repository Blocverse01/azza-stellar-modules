import redis from '@/cache/redis';
import logger from '@/resources/logger/logtail';

const SESSION_PREFIX = 'cb_pending:';
const SESSION_TTL_SECONDS = 30 * 60; // 30 minutes

export interface CrossBorderSessionData {
    recipientCountry: 'GH' | 'ZA' | 'KE' | 'UG' | 'RW' | 'BJ' | 'GB';
    recipientPhone: string; // GH/KE/RW/UG/BJ: MoMo phone, Paybill business number, or Till
    recipientName: string;
    kesDestinationType?: 'momo' | 'paybill' | 'till';
    accountReference?: string;
    ngnAmount: number;
    ghsAmount: number; // GH only
    zarAmount: number; // ZA only
    ugxAmount: number; // UG only
    kesAmount: number; // KE only
    rwfAmount?: number; // RW only
    xofAmount?: number; // BJ only
    gbpAmount?: number; // GB only
    fxRate: number;
    // GH/KE-specific
    networkSlug?: string;
    networkLabel?: string;
    // ZA-specific
    recipientBankAccount?: string;
    recipientBankCode?: string; // ZA: YellowCard networkId; GB: not used (sort_code used instead)
    recipientBankName?: string;
    /** UK sort code (6 digits). GB only. */
    recipientSortCode?: string;
    /** Cached bank list fetched from YellowCard — used for matching on user reply */
    zaBanks?: { name: string; networkId: string }[];
    state:
        | 'awaiting_network'
        | 'awaiting_bank'
        | 'awaiting_payment_method'
        | 'awaiting_momo_confirmation';
}

const sessionKey = (userId: string) => `${SESSION_PREFIX}${userId}`;

export async function getCrossBorderSession(
    userId: string,
    cbFlowId?: string
): Promise<CrossBorderSessionData | null> {
    const key = sessionKey(userId);
    const data = await redis.get(key);
    if (!data) {
        await logger.info('[CB-SESSION] get: MISS', { cbFlowId, key });
        return null;
    }
    try {
        const parsed = JSON.parse(data) as CrossBorderSessionData;
        await logger.info('[CB-SESSION] get: HIT', { cbFlowId, key, state: parsed.state });
        return parsed;
    } catch {
        await logger.warn('[CB-SESSION] get: PARSE_ERROR', { cbFlowId, key });
        return null;
    }
}

export async function setCrossBorderSession(
    userId: string,
    session: CrossBorderSessionData,
    cbFlowId?: string
): Promise<void> {
    const key = sessionKey(userId);
    await redis.setex(key, SESSION_TTL_SECONDS, JSON.stringify(session));
    await logger.info('[CB-SESSION] set', {
        cbFlowId,
        key,
        state: session.state,
        ttl: SESSION_TTL_SECONDS,
    });
}

export async function clearCrossBorderSession(
    userId: string,
    cbFlowId?: string,
    caller?: string
): Promise<void> {
    const key = sessionKey(userId);
    // Fetch existing session before deleting so we can log what was cleared
    const existing = await redis.get(key);
    let existingState: string | null = null;
    if (existing) {
        try {
            existingState = (JSON.parse(existing) as CrossBorderSessionData).state;
        } catch {
            /* ignore */
        }
    }
    await redis.del(key);
    await logger.info('[CB-SESSION] clear', {
        cbFlowId,
        key,
        caller,
        existingState,
        hadSession: !!existing,
    });
}
