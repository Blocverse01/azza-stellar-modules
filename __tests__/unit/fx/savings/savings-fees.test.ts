import {
    calculateSavingsFeeQuoteFromPrices,
    sponsoredFeeForInnerTransaction,
} from '@/fx/savings/domain/savings-fee-calculations';

describe('Blend savings USDC fee charging', () => {
    it('adds the fee-bump envelope inclusion fee to the inner Soroban fee', () => {
        expect(sponsoredFeeForInnerTransaction('0.0119639')).toBe('0.0119739');
    });

    it('converts Blend and source-chain gas to USDC and rounds the authorization up', () => {
        expect(
            calculateSavingsFeeQuoteFromPrices({
                blendFeeXlm: '0.1000000',
                sourceTransferFeeUsd: '0.0200000',
                xlmUsd: '0.2500000',
                usdcUsd: '1.0000000',
            })
        ).toEqual({ estimatedFeeUsdc: '0.0450000', maxFeeUsdc: '0.0495000' });
    });

    it('fails closed when either market price is unavailable', () => {
        expect(() =>
            calculateSavingsFeeQuoteFromPrices({
                blendFeeXlm: '0.1000000',
                xlmUsd: '0',
                usdcUsd: '1',
            })
        ).toThrow('prices must be positive');
    });
});
