import { FIAT_RAIL_T_PLUS_N_DAYS } from '@/fx/treasury-recon/constants';
import { isSuccessStatus, normalizeIdempotentKey } from '@/fx/treasury-recon/dual-rail';

export const FIAT_RAIL_T_PLUS_N = FIAT_RAIL_T_PLUS_N_DAYS;
export const SOFT_MATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

export function normalizeMatchToken(value: string | null | undefined): string | null {
    if (!value) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

export function normalizeDurableKey(value: string | null | undefined): string | null {
    const token = normalizeMatchToken(value);
    if (!token) return null;
    return normalizeIdempotentKey(token).normalized;
}

export function isAzzaCompleteStatus(status: string | null | undefined): boolean {
    if (!status) return false;
    return isSuccessStatus(status);
}

export function toLagosDate(iso: string): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Lagos',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(iso));
}

export function addLagosCalendarDays(isoDate: string, days: number): string {
    const date = new Date(`${isoDate}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

export function isPastTPlusN(
    occurredIso: string | null | undefined,
    reconDate: string,
    tPlusNDays: number
): boolean {
    if (!occurredIso) return false;
    return addLagosCalendarDays(toLagosDate(occurredIso), tPlusNDays) <= reconDate;
}

export function amountsEqual(a: number, b: number): boolean {
    return Math.abs(a - b) < 0.005;
}
