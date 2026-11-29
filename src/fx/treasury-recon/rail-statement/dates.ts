import { addDays, format, parseISO } from 'date-fns';
import { formatInTimeZone } from 'date-fns-tz';
import { FIAT_RAIL_T_PLUS_N_DAYS } from '@/fx/treasury-recon/constants';

export const LAGOS_TIME_ZONE = 'Africa/Lagos';
export const SAFEHAVEN_T_PLUS_N_DAYS = FIAT_RAIL_T_PLUS_N_DAYS;
export const HONEYCOIN_T_PLUS_N_DAYS = FIAT_RAIL_T_PLUS_N_DAYS;
export const PALMPAY_T_PLUS_N_DAYS = FIAT_RAIL_T_PLUS_N_DAYS;
export const BLOCKRADAR_T_PLUS_N_DAYS = FIAT_RAIL_T_PLUS_N_DAYS;
export const RAIL_STATEMENT_RETENTION_MONTHS = 24;

const LAGOS_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertLagosDate(value: string): string {
    if (!LAGOS_DATE_RE.test(value) || Number.isNaN(parseISO(`${value}T00:00:00Z`).getTime())) {
        throw new Error(`Invalid Lagos calendar date: ${value}`);
    }
    return value;
}

export function todayLagosDate(now = new Date()): string {
    return formatInTimeZone(now, LAGOS_TIME_ZONE, 'yyyy-MM-dd');
}

export function previousLagosDate(now = new Date()): string {
    const today = todayLagosDate(now);
    return format(addDays(parseISO(`${today}T00:00:00Z`), -1), 'yyyy-MM-dd');
}

export function lagosRailPullWindow(
    reconDate: string,
    lookbackDays = SAFEHAVEN_T_PLUS_N_DAYS
): { fromDate: string; toDate: string; lookbackDays: number } {
    const toDate = assertLagosDate(reconDate);
    const fromDate = format(addDays(parseISO(`${toDate}T00:00:00Z`), -lookbackDays), 'yyyy-MM-dd');
    return { fromDate, toDate, lookbackDays };
}

export function retainUntilFrom(pulledAt: Date, months = RAIL_STATEMENT_RETENTION_MONTHS): Date {
    const retainUntil = new Date(pulledAt.getTime());
    retainUntil.setUTCMonth(retainUntil.getUTCMonth() + months);
    return retainUntil;
}
