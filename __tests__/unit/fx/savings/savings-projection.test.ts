import {
    formatSavingsApy,
    parseSavingsAmount,
    projectSavings,
} from '@/fx/savings/domain/savings-projection';

describe('Savings estimates', () => {
    it('uses an annual APY as a fraction and scales earnings with principal', () => {
        expect(formatSavingsApy('0.05')).toBe('5.00%');
        expect(formatSavingsApy('0.000001')).toBe('<0.01%');
        expect(formatSavingsApy('0')).toBe('0.00%');
        expect(projectSavings('250', '0.05')).toEqual({
            amountUsdc: '250',
            yieldUsdc: '12.50',
            totalUsdc: '262.50',
        });
        expect(projectSavings('500', '0.05').yieldUsdc).toBe('25.00');
    });
    it.each([
        '0',
        '-1',
        'NaN',
        'Infinity',
        '250 USDT',
        '1e3',
        '1.00000001',
        '10,00',
        '10000000000000',
    ])('rejects invalid or unsupported input %s', (text) => {
        expect(parseSavingsAmount(text)).toBeNull();
    });
    it('accepts exact USDC amounts without float rounding', () => {
        expect(parseSavingsAmount('10,000 USDC')).toBe('10000');
        expect(parseSavingsAmount('0.0000001 USDC')).toBe('0.0000001');
        expect(projectSavings('100', '0').yieldUsdc).toBe('0.00');
    });
});
