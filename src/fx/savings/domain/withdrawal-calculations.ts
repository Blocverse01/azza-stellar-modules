import Decimal from 'decimal.js';

export const calculateWithdrawalPrincipalReduction = (input: {
    mode: 'partial' | 'full';
    amountUsdc: string | null;
    positionBalanceUsdc: string;
    remainingPrincipalUsdc: string;
}) => {
    const remainingPrincipal = Decimal.max(input.remainingPrincipalUsdc, 0);
    if (input.mode === 'full') return remainingPrincipal.toFixed(7);
    return Decimal.min(
        remainingPrincipal,
        new Decimal(input.amountUsdc!)
            .div(input.positionBalanceUsdc)
            .mul(remainingPrincipal)
            .toDecimalPlaces(7, Decimal.ROUND_HALF_UP)
    ).toFixed(7);
};

export const isWithdrawalFeeWithinCap = (feeXlm: string, maximumFeeXlm: string) =>
    new Decimal(feeXlm).lte(maximumFeeXlm);

export const calculateWithdrawalPayoutAmount = (grossAmountUsdc: string, feeUsdc: string) => {
    const payout = new Decimal(grossAmountUsdc).minus(feeUsdc).toDecimalPlaces(7);
    if (payout.lte(0)) throw new RangeError('Withdrawal payout must remain positive after fees');
    return payout.toFixed(7);
};
