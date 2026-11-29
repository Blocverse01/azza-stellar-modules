import crypto from 'node:crypto';
import env from '@/constants/env';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PREFIX = 'brfsealed:v1:';

export class PayoutDetailsKeyMissingError extends Error {
    constructor() {
        super('BLOCKRADAR_PAYOUT_DETAILS_KEY is not configured');
        this.name = 'PayoutDetailsKeyMissingError';
    }
}

// Normalised so the same key entered in another case still has the same id.
const keyId = (hex: string) =>
    crypto.createHash('sha256').update(hex.toLowerCase()).digest('hex').slice(0, 8);

// The previous key keeps payouts sealed before a rotation readable until they settle.
const keyring = (): Map<string, Buffer> =>
    new Map(
        [env.BLOCKRADAR_PAYOUT_DETAILS_KEY, env.BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY]
            .filter((hex): hex is string => !!hex)
            .map((hex) => [keyId(hex), Buffer.from(hex, 'hex')])
    );

export const payoutDetailsKeyConfigured = (): boolean => !!env.BLOCKRADAR_PAYOUT_DETAILS_KEY;

// The bank details and home address ride inside payout job data that Redis keeps indefinitely, so they
// travel sealed and are opened only by the executor. The user id is bound in, so a blob cannot be moved
// onto another user's payout.
export const sealPaymentMethodData = (data: Record<string, unknown>, userId: string): string => {
    const hex = env.BLOCKRADAR_PAYOUT_DETAILS_KEY;
    if (!hex) throw new PayoutDetailsKeyMissingError();
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, Buffer.from(hex, 'hex'), iv);
    cipher.setAAD(Buffer.from(userId, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return `${PREFIX}${keyId(hex)}:${Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString('base64')}`;
};

export const openPaymentMethodData = (sealed: unknown, userId: string): unknown => {
    if (typeof sealed !== 'string' || !sealed.startsWith(PREFIX)) return undefined;
    const [kid, body] = sealed.slice(PREFIX.length).split(':');
    const key = kid ? keyring().get(kid) : undefined;
    if (!key || !body) return undefined;
    const raw = Buffer.from(body, 'base64');
    if (raw.length <= IV_BYTES + TAG_BYTES) return undefined;
    try {
        const decipher = crypto.createDecipheriv(ALGORITHM, key, raw.subarray(0, IV_BYTES));
        decipher.setAAD(Buffer.from(userId, 'utf8'));
        decipher.setAuthTag(raw.subarray(raw.length - TAG_BYTES));
        const plaintext = Buffer.concat([
            decipher.update(raw.subarray(IV_BYTES, raw.length - TAG_BYTES)),
            decipher.final(),
        ]).toString('utf8');
        return JSON.parse(plaintext);
    } catch {
        return undefined;
    }
};
