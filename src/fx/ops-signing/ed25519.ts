import { createPublicKey, verify } from 'node:crypto';

export const OPS_ACTION_MESSAGE_PREFIX = 'ops-action:v1:';
export const OPS_ACTION_MAX_AGE_MS = 60_000;
export const OPS_ACTION_MAX_FUTURE_MS = 5_000;
export const OPS_ACTION_SIGNATURE_HEADER = 'x-ops-action-signature';
export const OPS_ACTION_ADMIN_ID_HEADER = 'x-admin-id';

/** Ed25519 signatures are 64 bytes → 88-char base64 with padding. */
const ED25519_SIGNATURE_B64 = /^[A-Za-z0-9+/]{86}==$/;

export type OpsActionAssertion = {
    action: string;
    provider: string | null;
    txId: string;
    targetStatus: string | null;
    actorId: string;
    timestamp: string;
    nonce: string;
};

export function canonicalSignedJson(body: Record<string, unknown>): string {
    return JSON.stringify(
        Object.fromEntries(
            Object.keys(body)
                .sort()
                .map((key) => [key, body[key]])
        )
    );
}

export function opsActionSignPayload(assertion: OpsActionAssertion): Record<string, unknown> {
    return {
        action: assertion.action,
        actorId: assertion.actorId,
        nonce: assertion.nonce,
        provider: assertion.provider,
        targetStatus: assertion.targetStatus,
        timestamp: assertion.timestamp,
        txId: assertion.txId,
    };
}

export function canonicalOpsActionMessage(assertion: OpsActionAssertion): string {
    return `${OPS_ACTION_MESSAGE_PREFIX}${canonicalSignedJson(opsActionSignPayload(assertion))}`;
}

export function opsActionSigningPublicKey(keys?: {
    OPS_ACTION_SIGNING_PUBLIC_KEY?: string;
    NOMBA_OPS_RESOLUTION_PUBLIC_KEY?: string;
}): string {
    const source = keys ?? process.env;
    return (
        source.OPS_ACTION_SIGNING_PUBLIC_KEY?.trim() ||
        source.NOMBA_OPS_RESOLUTION_PUBLIC_KEY?.trim() ||
        ''
    );
}

export function loadEd25519PublicKey(publicPem: string) {
    const key = createPublicKey(publicPem.replace(/\\n/g, '\n'));
    if (key.asymmetricKeyType !== 'ed25519') {
        throw new Error('not_ed25519');
    }
    return key;
}

export function verifyEd25519PemSignature(
    message: string,
    signature: string,
    publicPem: string
): boolean {
    if (!publicPem || !ED25519_SIGNATURE_B64.test(signature)) return false;
    try {
        const key = loadEd25519PublicKey(publicPem);
        return verify(null, Buffer.from(message), key, Buffer.from(signature, 'base64'));
    } catch {
        return false;
    }
}

export type OpsActionVerifyFailure =
    | 'unsigned'
    | 'signing_unavailable'
    | 'invalid_signature'
    | 'stale_signature';

export function assertionTimestampMs(timestamp: string): number {
    return Date.parse(timestamp);
}

export function verifyOpsActionAssertion(
    assertion: OpsActionAssertion,
    signature: string,
    publicPem: string,
    nowMs: number = Date.now()
): { ok: true } | { ok: false; reason: OpsActionVerifyFailure } {
    if (!publicPem) return { ok: false, reason: 'signing_unavailable' };
    if (!signature) return { ok: false, reason: 'unsigned' };
    const issued = assertionTimestampMs(assertion.timestamp);
    if (!Number.isFinite(issued)) return { ok: false, reason: 'stale_signature' };
    const age = nowMs - issued;
    if (age < -OPS_ACTION_MAX_FUTURE_MS || age > OPS_ACTION_MAX_AGE_MS) {
        return { ok: false, reason: 'stale_signature' };
    }
    if (!verifyEd25519PemSignature(canonicalOpsActionMessage(assertion), signature, publicPem)) {
        return { ok: false, reason: 'invalid_signature' };
    }
    return { ok: true };
}
