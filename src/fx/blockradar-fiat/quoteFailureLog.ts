import { REDACTED_LOG_VALUE, sanitizeLogMetadata } from '@/resources/logger/sanitize';
import { BlockradarFiatApiError } from './errors';

const LAST4_KEYS = new Set([
    'accountnumber',
    'routingnumber',
    'bankcode',
    'iban',
    'transitnumber',
    'institutionnumber',
    'branchnumber',
    'branchcode',
]);

const REDACT_KEYS = new Set([
    'firstname',
    'lastname',
    'middlename',
    'businessname',
    'accountholdername',
    'holdername',
    'address',
    'addressline',
    'addressline1',
    'addressline2',
    'addressline3',
    'street',
    'streetaddress',
    'email',
    'emailaddress',
    'phone',
    'phonenumber',
    'mobile',
    'telephone',
    'name',
]);

const FIELD_NAME_KEYS = new Set(['field', 'path', 'param', 'property', 'instancepath', 'keyword']);
const VALUE_KEYS = new Set(['value', 'received', 'input', 'actual', 'rejectedvalue']);
const IDENTIFIER_KEYS = new Set([
    'requestid',
    'rayid',
    'sessionid',
    'endpoint',
    'path',
    'code',
    'method',
]);

type BankFieldKind = 'last4' | 'redact';

type BankSecrets = {
    last4: Map<string, string>;
    redact: string[];
};

const canonicalizeKey = (key: string): string => key.replace(/[_-]/g, '').toLowerCase();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);

const maskLast4 = (value: string): string => {
    const digits = value.replace(/\D/g, '');
    if (digits.length >= 4) return `••••${digits.slice(-4)}`;
    if (value.length >= 4) return `••••${value.slice(-4)}`;
    return REDACTED_LOG_VALUE;
};

const fieldKindFromName = (name: string): BankFieldKind | null => {
    const parts = name.split(/[./[\]]+/).filter(Boolean);
    let kind: BankFieldKind | null = null;
    for (const part of parts) {
        const canonical = canonicalizeKey(part);
        if (LAST4_KEYS.has(canonical)) kind = 'last4';
        else if (REDACT_KEYS.has(canonical) && kind !== 'last4') kind = 'redact';
    }
    return kind;
};

const keyKind = (key: string): BankFieldKind | null => fieldKindFromName(key);

const siblingFieldKind = (value: Record<string, unknown>): BankFieldKind | null => {
    for (const [key, nested] of Object.entries(value)) {
        if (!FIELD_NAME_KEYS.has(canonicalizeKey(key)) || typeof nested !== 'string') continue;
        const kind = fieldKindFromName(nested);
        if (kind) return kind;
    }
    return null;
};

const rememberSecret = (secrets: BankSecrets, kind: BankFieldKind, raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length < 2) return;
    if (kind === 'last4') {
        const masked = maskLast4(trimmed);
        secrets.last4.set(trimmed, masked);
        const digits = trimmed.replace(/\D/g, '');
        if (digits.length >= 4) secrets.last4.set(digits, masked);
        return;
    }
    if (!secrets.redact.includes(trimmed)) secrets.redact.push(trimmed);
};

const collect = (
    value: unknown,
    secrets: BankSecrets,
    kind: BankFieldKind | null,
    seen: WeakSet<object>
) => {
    if (typeof value === 'string' && kind) {
        rememberSecret(secrets, kind, value);
        return;
    }
    if (typeof value === 'number' && kind === 'last4') {
        rememberSecret(secrets, kind, String(value));
        return;
    }
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
        for (const item of value) collect(item, secrets, kind, seen);
        return;
    }
    if (!isPlainObject(value)) return;
    const siblingKind = siblingFieldKind(value);
    for (const [key, nested] of Object.entries(value)) {
        const canonical = canonicalizeKey(key);
        const nextKind = keyKind(key) ?? (VALUE_KEYS.has(canonical) ? siblingKind : null);
        collect(nested, secrets, nextKind, seen);
    }
};

const maskEmailsPhonesAndDigitRuns = (text: string): string =>
    text
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, REDACTED_LOG_VALUE)
        .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/gi, (iban) => maskLast4(iban))
        .replace(/\+?\d[\d\s().-]{6,}\d/g, (match) => {
            const digits = match.replace(/\D/g, '');
            return digits.length >= 7 ? maskLast4(digits) : match;
        })
        .replace(/\d{5,}/g, (digits) => maskLast4(digits));

const applyCollectedSecrets = (text: string, secrets: BankSecrets): string => {
    let next = text;
    const last4Values = [...secrets.last4.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [raw, masked] of last4Values) {
        if (!raw || next.indexOf(raw) === -1) continue;
        next = next.split(raw).join(masked);
    }
    const names = [...secrets.redact].sort((a, b) => b.length - a.length);
    for (const raw of names) {
        if (raw.length < 2 || next.indexOf(raw) === -1) continue;
        next = next.split(raw).join(REDACTED_LOG_VALUE);
    }
    return maskEmailsPhonesAndDigitRuns(next);
};

const applyMask = (
    value: unknown,
    secrets: BankSecrets,
    kind: BankFieldKind | null,
    keepRaw: boolean,
    seen: WeakSet<object>
): unknown => {
    if (typeof value === 'string') {
        if (kind === 'last4') return maskLast4(value);
        if (kind === 'redact') return REDACTED_LOG_VALUE;
        return keepRaw ? value : applyCollectedSecrets(value, secrets);
    }
    if (typeof value === 'number' && kind === 'last4') return maskLast4(String(value));
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) {
        return value.map((item) => applyMask(item, secrets, kind, keepRaw, seen));
    }
    if (!isPlainObject(value)) return value;
    const siblingKind = siblingFieldKind(value);
    const masked: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
        const canonical = canonicalizeKey(key);
        const nextKind = keyKind(key) ?? (VALUE_KEYS.has(canonical) ? siblingKind : null);
        masked[key] = applyMask(
            nested,
            secrets,
            nextKind,
            keepRaw || IDENTIFIER_KEYS.has(canonical),
            seen
        );
    }
    return masked;
};

const overlayLast4 = (sanitized: unknown, masked: unknown): unknown => {
    if (Array.isArray(sanitized) && Array.isArray(masked)) {
        return sanitized.map((item, index) => overlayLast4(item, masked[index]));
    }
    if (!isPlainObject(sanitized) || !isPlainObject(masked)) return sanitized;
    const next: Record<string, unknown> = { ...sanitized };
    for (const key of Object.keys(sanitized)) {
        if (keyKind(key) === 'last4' && typeof masked[key] === 'string') {
            next[key] = masked[key];
        } else {
            next[key] = overlayLast4(sanitized[key], masked[key]);
        }
    }
    return next;
};

export const maskBankDetailsForLog = (value: unknown): unknown => {
    const secrets: BankSecrets = { last4: new Map(), redact: [] };
    collect(value, secrets, null, new WeakSet());
    return applyMask(value, secrets, null, false, new WeakSet());
};

export const sanitizeQuoteFailureLog = <T>(value: T): T => {
    const masked = maskBankDetailsForLog(value);
    const sanitized = sanitizeLogMetadata(masked);
    return overlayLast4(sanitized, masked) as T;
};

export const quoteFailureDetails = (error: unknown): Record<string, unknown> => {
    if (!(error instanceof BlockradarFiatApiError)) {
        return sanitizeQuoteFailureLog({
            error: error instanceof Error ? error.message : String(error),
        });
    }
    return sanitizeQuoteFailureLog({
        endpoint: error.method ? `${error.method} ${error.path}` : error.path,
        statusCode: error.statusCode,
        code: error.code,
        requestId: error.requestId,
        rayId: error.rayId,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
    });
};
