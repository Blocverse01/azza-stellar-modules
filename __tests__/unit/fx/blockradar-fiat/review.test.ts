jest.mock('@/resources/utils/currency', () => ({
    formatNumberAsCurrency: (amount: number, currency: string) =>
        currency === 'CAD'
            ? `CA$${amount.toFixed(2)}`
            : currency === 'GBP'
              ? `£${amount.toFixed(2)}`
              : `$${amount.toFixed(2)}`,
    prettifyNumber: (amount: number) => String(amount),
}));

import { describe, expect, it } from '@jest/globals';
import {
    buildReviewSummary,
    formatPayoutRate,
    quoteExpiresAt,
    quoteHasExpired,
} from '@/fx/blockradar-fiat/review';

const quote = {
    tokenName: 'USDC',
    amountUsd: 100,
    feeUsd: 2,
    receive: 94.59,
    tokenAmountToDebit: 100,
    rate: '0.9958',
    partnerFee: 3,
    quotedAt: '2026-11-18T09:00:00.000Z',
    sessionExpiresAt: '2026-11-18T09:10:00.000Z',
};

describe('formatPayoutRate', () => {
    it.each([
        ['USD', '0.9958', '$0.9958'],
        ['CAD', '0.9958', 'CA$0.9958'],
        ['GBP', '0.7561626369897070617', '£0.7562'],
    ] as const)('formats %s at 4dp with a currency symbol', (currency, rate, expected) => {
        expect(formatPayoutRate(rate, currency)).toBe(expected);
    });

    it('rounds half-up at 4dp and falls back to the currency code', () => {
        expect(formatPayoutRate('0.75615', 'GBP')).toBe('£0.7562');
        expect(formatPayoutRate('0.75614', 'GBP')).toBe('£0.7561');
        expect(formatPayoutRate('0.9958', 'XXX')).toBe('XXX0.9958');
        expect(formatPayoutRate('0.9958', 'NOTA')).toBe('NOTA0.9958');
    });
});

describe('buildReviewSummary', () => {
    it('shows sold amount, 4dp rate, Azza fee, receive, masked account, arrival and expiry', () => {
        const summary = buildReviewSummary({
            quote,
            currency: 'USD',
            accountName: 'Ada Obi',
            accountNumber: '000123456789',
            arrivalText: '1-3 business days',
        });

        expect(summary).toContain('You sell: 100 USDC ($100.00)');
        expect(summary).toContain('Rate: 1 USDC = $0.9958');
        expect(summary).toContain('Azza fee: $2.00');
        expect(summary).toContain('Recipient gets: $94.59');
        expect(summary).toContain('To: Ada Obi, account •••• 6789');
        expect(summary).toContain('Arrives in 1-3 business days.');
        expect(summary).toContain('Quote expires at');
        expect(summary).toContain('WAT');
        expect(summary).not.toContain('Partner fee');
        expect(summary).not.toContain('Route:');
        expect(summary).not.toContain('Blockradar rate');
        expect(summary).not.toContain('000123456789');
        expect(summary).not.toContain('This quote replaced an expired one');
    });

    it('flags a replacement quote after expiry', () => {
        const summary = buildReviewSummary({
            quote,
            currency: 'CAD',
            accountName: 'Ada Obi',
            accountNumber: '1234567',
            quoteUpdated: true,
        });

        expect(summary.startsWith('This quote replaced an expired one.')).toBe(true);
        expect(summary).toContain('Rate: 1 USDC = CA$0.9958');
        expect(summary).not.toContain('Route:');
        expect(summary).not.toContain('Partner fee');
    });

    it('formats GBP with a pound symbol and omits route and partner fee', () => {
        const summary = buildReviewSummary({
            quote: {
                ...quote,
                rate: '0.7561626369897070617',
                amountUsd: 25,
                feeUsd: 0.25,
                receive: 16.45,
                tokenAmountToDebit: 24.97,
            },
            currency: 'GBP',
            accountName: 'Ada Obi',
            accountNumber: '12345678',
            arrivalText: 'same day',
        });

        expect(summary).toContain('You sell: 24.97 USDC ($25.00)');
        expect(summary).toContain('Rate: 1 USDC = £0.7562');
        expect(summary).toContain('Azza fee: $0.25');
        expect(summary).toContain('Recipient gets: £16.45');
        expect(summary).toContain('To: Ada Obi, account •••• 5678');
        expect(summary).toContain('Arrives same day.');
        expect(summary).not.toContain('Partner fee');
        expect(summary).not.toContain('Route:');
        expect(summary).not.toContain('UK bank');
        expect(summary).not.toContain('0.7561626369897070617');
        expect(summary).not.toContain('Blockradar rate');
    });
});

describe('quote expiry', () => {
    it('uses the Blockradar session expiry when present', () => {
        expect(quoteExpiresAt(quote).toISOString()).toBe('2026-11-18T09:10:00.000Z');
    });

    it('treats a quote as expired inside the buffer before session end', () => {
        expect(quoteHasExpired(quote, Date.parse('2026-11-18T09:09:50.000Z'))).toBe(true);
        expect(quoteHasExpired(quote, Date.parse('2026-11-18T09:00:00.000Z'))).toBe(false);
    });
});
