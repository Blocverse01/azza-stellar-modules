import Decimal from 'decimal.js';
import { formatInTimeZone } from 'date-fns-tz';
import { FOUR } from '@/constants/numbers';
import { formatNumberAsCurrency, prettifyNumber } from '@/resources/utils/currency';
import { maskAccountNumber } from './payoutForm';
import { BLOCKRADAR_FIAT_CORRIDORS, type BlockradarFiatCurrency } from './payout';

export const DEFAULT_QUOTE_TTL_MS = 10 * 60 * 1000;
export const QUOTE_EXPIRY_BUFFER_MS = 15_000;
export const WAT_TIMEZONE = 'Africa/Lagos';

export type ReviewQuote = {
    tokenName: string;
    amountUsd: number;
    feeUsd: number;
    receive: number;
    tokenAmountToDebit: number;
    rate: string;
    partnerFee: number;
    quotedAt: string;
    sessionExpiresAt?: string | null;
};

export const quoteExpiresAt = (quote: Pick<ReviewQuote, 'quotedAt' | 'sessionExpiresAt'>): Date => {
    const fromSession = quote.sessionExpiresAt ? Date.parse(quote.sessionExpiresAt) : NaN;
    if (Number.isFinite(fromSession)) return new Date(fromSession);
    const quotedAt = Date.parse(quote.quotedAt);
    return new Date((Number.isFinite(quotedAt) ? quotedAt : Date.now()) + DEFAULT_QUOTE_TTL_MS);
};

export const quoteHasExpired = (
    quote: Pick<ReviewQuote, 'quotedAt' | 'sessionExpiresAt'>,
    now = Date.now()
): boolean => now >= quoteExpiresAt(quote).getTime() - QUOTE_EXPIRY_BUFFER_MS;

export const formatWatTime = (value: Date | string) =>
    `${formatInTimeZone(value, WAT_TIMEZONE, 'HH:mm')} WAT`;

export const formatWatDateTime = (value: Date | string) =>
    `${formatInTimeZone(value, WAT_TIMEZONE, 'dd MMM yyyy, HH:mm')} WAT`;

const currencyPrefix = (currency: string): string => {
    try {
        const symbol = new Intl.NumberFormat('en-US', { style: 'currency', currency })
            .formatToParts(0)
            .find((part) => part.type === 'currency')?.value;
        // Intl uses ¤ when it has no symbol for the code.
        if (!symbol || symbol === '¤') return currency;
        return symbol;
    } catch {
        return currency;
    }
};

// formatNumberAsCurrency snaps to 2dp; confirm rates need 4dp half-up.
export const formatPayoutRate = (rate: string, currency: string): string => {
    const amount = new Decimal(rate).toDecimalPlaces(FOUR, Decimal.ROUND_HALF_UP).toFixed(FOUR);
    return `${currencyPrefix(currency)}${amount}`;
};

export const buildReviewSummary = (params: {
    quote: ReviewQuote;
    currency: BlockradarFiatCurrency;
    accountName: string;
    accountNumber: string;
    arrivalText?: string;
    quoteUpdated?: boolean;
}): string => {
    const corridor = BLOCKRADAR_FIAT_CORRIDORS[params.currency];
    const arrival =
        params.arrivalText === 'same day'
            ? 'Arrives same day.'
            : `Arrives in ${params.arrivalText ?? 'about 1 business day'}.`;
    const lines = [
        ...(params.quoteUpdated
            ? ['This quote replaced an expired one. Review the new amounts.']
            : []),
        `You sell: ${prettifyNumber(params.quote.tokenAmountToDebit, 2)} ${params.quote.tokenName} (${formatNumberAsCurrency(params.quote.amountUsd, 'USD')})`,
        `Rate: 1 ${params.quote.tokenName} = ${formatPayoutRate(params.quote.rate, corridor.currency)}`,
        `Azza fee: ${formatNumberAsCurrency(params.quote.feeUsd, 'USD')}`,
        `Recipient gets: ${formatNumberAsCurrency(params.quote.receive, corridor.currency)}`,
        `To: ${params.accountName}, account ${maskAccountNumber(params.accountNumber)}`,
        arrival,
        `Quote expires at ${formatWatTime(quoteExpiresAt(params.quote))}.`,
    ];
    return lines.join('\n');
};
