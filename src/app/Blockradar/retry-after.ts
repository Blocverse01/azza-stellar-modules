/**
 * Parse `Retry-After` as delta-seconds or HTTP-date. Does not shorten the
 * server delay. Null if missing/unparseable.
 */
export function parseRetryAfterHeader(
    value: string | null | undefined,
    nowMs = Date.now()
): number | null {
    if (value == null) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const seconds = Number(trimmed);
        if (!Number.isFinite(seconds) || seconds < 0) return null;
        return Math.ceil(seconds * 1000);
    }
    const date = Date.parse(trimmed);
    if (!Number.isFinite(date)) return null;
    return Math.max(0, date - nowMs);
}
