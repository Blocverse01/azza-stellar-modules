// `outcome` says whether Blockradar may have applied the request: an execute with outcome
// 'unknown' must be reconciled by reference, never re-sent with a new reference or refunded blind.
export type BlockradarFiatRequestOutcome = 'not_sent' | 'rejected' | 'unknown';

export type BlockradarFiatHttpMethod = 'GET' | 'POST';

export class BlockradarFiatApiError extends Error {
    public readonly statusCode: number;
    public readonly path: string;
    public readonly method?: BlockradarFiatHttpMethod;
    public readonly outcome: BlockradarFiatRequestOutcome;
    public readonly code?: string;
    public readonly requestId?: string;
    // Cloudflare's id for the request; the only trace Blockradar has when its origin fails (502/504).
    public readonly rayId?: string;
    // Provider body extras (validation fields, nested errors). Mask before logging — they can echo bank details.
    public readonly details?: unknown;

    constructor(params: {
        message: string;
        statusCode: number;
        path: string;
        method?: BlockradarFiatHttpMethod;
        outcome: BlockradarFiatRequestOutcome;
        code?: string;
        requestId?: string;
        rayId?: string;
        details?: unknown;
    }) {
        super(params.message);
        this.name = 'BlockradarFiatApiError';
        this.statusCode = params.statusCode;
        this.path = params.path;
        this.method = params.method;
        this.outcome = params.outcome;
        this.code = params.code;
        this.requestId = params.requestId;
        this.rayId = params.rayId;
        this.details = params.details;
    }
}

export const REFERENCE_FILTER_IGNORED = 'REFERENCE_FILTER_IGNORED';

const SESSION_CODES = new Set([
    'FIAT_WITHDRAWAL_SESSION_EXPIRED',
    'FIAT_WITHDRAWAL_SESSION_UNAVAILABLE',
]);

export const isFiatSessionError = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError && !!error.code && SESSION_CODES.has(error.code);

export const isCustomerEligibilityError = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError && !!error.code?.startsWith('CUSTOMER_');

export const isInsufficientPayoutBalanceError = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError &&
    (error.code?.toLowerCase() === 'insufficient_balance' ||
        /insufficient (token )?balance/i.test(error.message));

export const isRouteUnsupportedError = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError &&
    (error.code === 'OFFRAMP_ROUTE_UNSUPPORTED' ||
        /not supported at the moment/i.test(error.message));

const PARTNER_UNAVAILABLE_STATUSES = new Set([0, 502, 503, 504]);

export const isPayoutPartnerUnavailable = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError && PARTNER_UNAVAILABLE_STATUSES.has(error.statusCode);

export const isPaymentMethodResolveClientError = (error: unknown): boolean =>
    error instanceof BlockradarFiatApiError &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    error.path.includes('/payment-method/resolve');
