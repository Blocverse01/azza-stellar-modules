import Decimal from 'decimal.js';

const STROOP_XLM = new Decimal('0.0000001');
const AUTHORIZATION_MULTIPLIER = new Decimal('1.10');

const ceil7 = (value: Decimal.Value) =>
    new Decimal(value).toDecimalPlaces(7, Decimal.ROUND_CEIL).toFixed(7);

export const sponsoredFeeForInnerTransaction = (innerFeeXlm: string) =>
    new Decimal(innerFeeXlm).plus(STROOP_XLM.mul(100)).toFixed(7);

export const calculateSavingsFeeQuoteFromPrices = (input: {
    blendFeeXlm: string;
    sourceTransferFeeUsd?: string | null;
    xlmUsd: string;
    usdcUsd: string;
}) => {
    if (new Decimal(input.xlmUsd).lte(0) || new Decimal(input.usdcUsd).lte(0)) {
        throw new RangeError('Savings fee prices must be positive');
    }
    const blendFeeUsdc = new Decimal(input.blendFeeXlm).mul(input.xlmUsd).div(input.usdcUsd);
    const sourceFeeUsdc = new Decimal(input.sourceTransferFeeUsd ?? 0).div(input.usdcUsd);
    const estimatedFeeUsdc = ceil7(blendFeeUsdc.plus(sourceFeeUsdc));
    const maxFeeUsdc = ceil7(new Decimal(estimatedFeeUsdc).mul(AUTHORIZATION_MULTIPLIER));
    return { estimatedFeeUsdc, maxFeeUsdc } as const;
};
