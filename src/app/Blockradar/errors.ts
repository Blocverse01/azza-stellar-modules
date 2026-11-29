import { ZodError } from 'zod';
import { BlockradarWalletProviderError } from '@/app/AzzaWalletManager/providers/blockradar/resources/errors';

export class BlockradarMasterWalletApiClientError extends Error {
    public requestUrl: string;
    public statusCode: number;
    public rawJsonResponse: unknown;
    public requestData: unknown;
    public neverSent: boolean;
    public retryAfterMs?: number;

    constructor(params: {
        message: string;
        requestUrl: string;
        statusCode: number;
        rawJsonResponse: unknown;
        requestData?: unknown;
        neverSent?: boolean;
        retryAfterMs?: number;
    }) {
        super(params.message);
        this.requestUrl = params.requestUrl;
        this.statusCode = params.statusCode;
        this.rawJsonResponse = params.rawJsonResponse;
        this.requestData = params.requestData;
        this.neverSent = params.neverSent ?? false;
        this.retryAfterMs = params.retryAfterMs;
        this.name = 'BlockradarMasterWalletApiClientError';
    }
}

export const isGaslessSwapUnavailableError = (error: unknown): boolean =>
    error instanceof BlockradarMasterWalletApiClientError &&
    error.statusCode === 400 &&
    /gasless swap unavailable/i.test(error.message);

// 401/429 are left out: Blockradar has processed POSTs it answered with them (see the withdraw no-retry fix, #582).
const REJECTED_BEFORE_PROCESSING = new Set([400, 403, 404, 422]);

// Blockradar refuses these before creating a transaction. Anything else (timeout, 5xx, unreadable response) may have been acted on.
export const isRejectedBeforeProcessing = (error: unknown): boolean =>
    error instanceof BlockradarMasterWalletApiClientError &&
    (error.neverSent || REJECTED_BEFORE_PROCESSING.has(error.statusCode));

export type ProviderFailureClass =
    | 'validation'
    | 'provider_precheck'
    | 'rejected_before_processing'
    | 'provider_returned_failed'
    | 'unknown';

export type SanitizedProviderFailure = {
    requestSent: boolean;
    class: ProviderFailureClass;
    statusCode?: number;
    code?: string;
    message?: string;
    providerId?: string;
    providerHash?: string;
};

const BEARER_IN_TEXT = /(?:authorization\s*[:=]\s*)?bearer\s+\S+/gi;
const AUTH_HEADER_IN_TEXT = /authorization\s*[:=]\s*\S+/gi;
const SECRET_KV_IN_TEXT =
    /\b(?:x-api-key|api[_-]?key|secret|password|token|authorization|key)\s*[:=]\s*\S+/gi;
const JWT_IN_TEXT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const LONG_HEX_IN_TEXT = /\b(?:0x)?[a-fA-F0-9]{32,}\b/g;
const LONG_BASE58_IN_TEXT = /[1-9A-HJ-NP-Za-km-z]{64,88}/g;
const ADDRESS_IN_TEXT = /(?:[1-9A-HJ-NP-Za-km-z]{32,44}|0x[a-fA-F0-9]{40})/g;
const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_IN_TEXT = /\+?\d{10,15}/g;
const WEBHOOK_IN_TEXT = /wh_[A-Za-z0-9_-]+/gi;
const REDACTION_PLACEHOLDER = /\[(?:address|email|phone|webhook|token|hex|sig|secret)\]/;
const SAFE_DIAGNOSTIC = /^[A-Za-z0-9][A-Za-z0-9_ .,':()/+-]{0,79}$/;
const PROVIDER_STATUS = /^(FAILED|PENDING|SUCCESS)$/;
const SCREAMING_SNAKE_CODE = /^[A-Z]{2,}(?:_[A-Z0-9]+){1,6}$/;
const SECRET_ID_PREFIX = /^(sk|pk|api|key|token|secret|bearer)_/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVM_TX_HASH = /^0x[a-fA-F0-9]{64}$/;
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{86,88}$/;
const SHORT_OPAQUE_ID = /^[A-Za-z][A-Za-z0-9_-]{5,39}$/;
const BARE_HEX = /^(?:0x)?[a-fA-F0-9]{32,}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return null;
}

export function sanitizeProviderText(value: string): string {
    return value
        .replace(/\u2014/g, '-')
        .replace(BEARER_IN_TEXT, '[token]')
        .replace(AUTH_HEADER_IN_TEXT, '[token]')
        .replace(SECRET_KV_IN_TEXT, '[secret]')
        .replace(JWT_IN_TEXT, '[token]')
        .replace(LONG_HEX_IN_TEXT, '[hex]')
        .replace(LONG_BASE58_IN_TEXT, '[sig]')
        .replace(ADDRESS_IN_TEXT, '[address]')
        .replace(WEBHOOK_IN_TEXT, '[webhook]')
        .replace(EMAIL_IN_TEXT, '[email]')
        .replace(PHONE_IN_TEXT, '[phone]')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

function diagnosticMessage(value: string): string | undefined {
    const sanitized = sanitizeProviderText(value);
    if (!sanitized || REDACTION_PLACEHOLDER.test(sanitized)) return undefined;
    if (!SAFE_DIAGNOSTIC.test(sanitized)) return undefined;
    return sanitized;
}

function providerCode(data: unknown): string | undefined {
    const rec = asRecord(data);
    const code = rec?.code ?? rec?.errorCode;
    if (typeof code !== 'string' || code.length > 40) return undefined;
    if (PROVIDER_STATUS.test(code) || code === 'zod') return code;
    if (SCREAMING_SNAKE_CODE.test(code) && !BARE_HEX.test(code) && !SECRET_ID_PREFIX.test(code)) {
        return code;
    }
    return undefined;
}

function providerStatusCode(status: string | null | undefined): string {
    if (typeof status !== 'string') return 'FAILED';
    const normalized = status.toUpperCase();
    return PROVIDER_STATUS.test(normalized) ? normalized : 'FAILED';
}

function isExactAddress(value: string): boolean {
    return /^(?:[1-9A-HJ-NP-Za-km-z]{32,44}|0x[a-fA-F0-9]{40})$/.test(value);
}

function providerRef(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    if (isExactAddress(value) || SECRET_ID_PREFIX.test(value)) return undefined;
    if (EVM_TX_HASH.test(value) || SOLANA_SIGNATURE.test(value) || UUID_RE.test(value)) {
        return value;
    }
    if (BARE_HEX.test(value)) return undefined;
    if (SHORT_OPAQUE_ID.test(value) && /[_-]/.test(value)) return value;
    return undefined;
}

export function formatProviderFailureReason(failure: SanitizedProviderFailure): string {
    const parts = [
        failure.class,
        failure.requestSent ? 'sent' : 'unsent',
        failure.statusCode != null ? String(failure.statusCode) : null,
        failure.code ?? null,
        failure.providerId ? `id=${failure.providerId}` : null,
        failure.providerHash ? `hash=${failure.providerHash}` : null,
        failure.message ?? null,
    ].filter((part): part is string => Boolean(part));
    return parts.join(':').slice(0, 240);
}

export function classifyReturnedProviderFailure(result: {
    status?: string | null;
    id?: string | null;
    hash?: string | null;
}): SanitizedProviderFailure {
    return {
        requestSent: true,
        class: 'provider_returned_failed',
        code: providerStatusCode(result.status),
        providerId: providerRef(result.id),
        providerHash: providerRef(result.hash),
    };
}

export function classifyBlockradarCallError(error: unknown): SanitizedProviderFailure {
    if (error instanceof ZodError) {
        const path = error.issues[0]?.path
            .filter((part) => typeof part === 'string' || typeof part === 'number')
            .join('.');
        return {
            requestSent: false,
            class: 'validation',
            code: 'zod',
            message: diagnosticMessage(path ? `invalid ${path}` : 'invalid_request'),
        };
    }
    if (error instanceof BlockradarWalletProviderError) {
        return {
            requestSent: false,
            class: 'provider_precheck',
            message: diagnosticMessage(error.message),
        };
    }
    if (
        error instanceof BlockradarMasterWalletApiClientError &&
        isRejectedBeforeProcessing(error)
    ) {
        return {
            requestSent: !error.neverSent,
            class: 'rejected_before_processing',
            statusCode: error.statusCode,
            code: providerCode(error.rawJsonResponse),
            message: diagnosticMessage(error.message),
        };
    }
    return {
        requestSent: true,
        class: 'unknown',
        message: diagnosticMessage(error instanceof Error ? error.message : 'unknown_error'),
    };
}
