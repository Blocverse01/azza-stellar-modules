/** Hung withdraw POST: abort and look up by reference instead of sending a second debit. */
export const WITHDRAW_POST_TIMEOUT_MS = 15_000;

/**
 * Must outlast WITHDRAW_POST_TIMEOUT_MS so a live processor is not stalled into a
 * second run while the (non-idempotent) withdraw POST is still in flight.
 */
export const EVENT_DRIVEN_OFFRAMP_LOCK_DURATION_MS = 120_000;

export function isGetRequest(method: string | undefined): boolean {
    return (method ?? 'GET').toUpperCase() === 'GET';
}

export function isWithdrawTransportError(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
        return true;
    }
    if (error.name === 'TypeError') {
        return true;
    }
    const code =
        'code' in error && typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code
            : undefined;
    if (
        code === 'ABORT_ERR' ||
        code === 'UND_ERR_HEADERS_TIMEOUT' ||
        code === 'UND_ERR_BODY_TIMEOUT' ||
        code === 'UND_ERR_CONNECT_TIMEOUT' ||
        code === 'ETIMEDOUT' ||
        code === 'ECONNRESET' ||
        code === 'ECONNREFUSED' ||
        code === 'EPIPE'
    ) {
        return true;
    }
    return /aborted|timeout|network/i.test(error.message);
}
