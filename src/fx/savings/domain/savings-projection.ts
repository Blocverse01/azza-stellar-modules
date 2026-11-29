import Decimal from 'decimal.js';

export const parseSavingsAmount = (text: string): string | null => {
    const match = text
        .trim()
        .match(/^\$?\s*((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,7})?)\s*(?:USDC)?$/i);
    if (!match) return null;
    const amount = new Decimal(match[1].replace(/,/g, ''));
    return amount.gt(0) && amount.lt('10000000000000') ? amount.toFixed() : null;
};

export const formatSavingsApy = (apy: string) => {
    const percentage = new Decimal(apy).mul(100);
    if (percentage.gt(0) && percentage.lt('0.01')) return '<0.01%';
    if (percentage.lt(0) && percentage.gt('-0.01')) return '>−0.01%';
    return `${percentage.toFixed(2)}%`;
};

export const projectSavings = (amountUsdc: string, apy: string) => {
    const amount = new Decimal(amountUsdc);
    const rate = new Decimal(apy);
    if (!amount.isFinite() || amount.lte(0) || !rate.isFinite() || rate.lte(-1)) {
        throw new RangeError('Invalid savings projection');
    }
    const yieldUsdc = amount.mul(rate);
    return {
        amountUsdc: amount.toFixed(),
        yieldUsdc: yieldUsdc.toFixed(2, Decimal.ROUND_DOWN),
        totalUsdc: amount.plus(yieldUsdc).toFixed(2, Decimal.ROUND_DOWN),
    };
};
