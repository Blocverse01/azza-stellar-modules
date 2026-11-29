import {
    calculateWithdrawalPayoutAmount,
    calculateWithdrawalPrincipalReduction,
    isWithdrawalFeeWithinCap,
} from '@/fx/savings/domain/withdrawal-calculations';

describe('Blend savings withdrawal accounting', () => {
    it('deducts the authorized fee from the destination-chain payout', () => {
        expect(calculateWithdrawalPayoutAmount('5.0000000', '0.1234567')).toBe('4.8765433');
        expect(() => calculateWithdrawalPayoutAmount('0.1000000', '0.1000000')).toThrow(
            'must remain positive'
        );
    });

    it('reduces principal proportionally for a partial withdrawal', () => {
        expect(
            calculateWithdrawalPrincipalReduction({
                mode: 'partial',
                amountUsdc: '55.0000000',
                positionBalanceUsdc: '110.0000000',
                remainingPrincipalUsdc: '100.0000000',
            })
        ).toBe('50.0000000');
    });

    it('rounds proportional principal to seven decimals', () => {
        expect(
            calculateWithdrawalPrincipalReduction({
                mode: 'partial',
                amountUsdc: '1.0000000',
                positionBalanceUsdc: '3.0000000',
                remainingPrincipalUsdc: '1.0000000',
            })
        ).toBe('0.3333333');
    });

    it('reduces all remaining principal for a full withdrawal', () => {
        expect(
            calculateWithdrawalPrincipalReduction({
                mode: 'full',
                amountUsdc: null,
                positionBalanceUsdc: '140.0000000',
                remainingPrincipalUsdc: '100.0000000',
            })
        ).toBe('100.0000000');
    });

    it('accepts a fee exactly at the authorization cap', () => {
        expect(isWithdrawalFeeWithinCap('0.1000000', '0.1000000')).toBe(true);
    });

    it('rejects a fee one stroop above the authorization cap', () => {
        expect(isWithdrawalFeeWithinCap('0.1000001', '0.1000000')).toBe(false);
    });
});
