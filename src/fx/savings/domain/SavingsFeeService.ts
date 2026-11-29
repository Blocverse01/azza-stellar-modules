import Decimal from 'decimal.js';
import { getBlockradarAssetId } from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { SavingsUnavailableError } from '@/fx/savings/shared/errors';
import cryptoAssetPriceService from '@/runtime/crypto-asset-price';
import azzaWalletManager from '@/runtime/wallet';
import { calculateSavingsFeeQuoteFromPrices } from '@/fx/savings/domain/savings-fee-calculations';
export { sponsoredFeeForInnerTransaction } from '@/fx/savings/domain/savings-fee-calculations';

const getSavingsFeePrices = async () => {
    const [xlmUsd, usdcUsd] = await Promise.all([
        cryptoAssetPriceService.getAssetPrice('XLM', 'USD'),
        cryptoAssetPriceService.getAssetPrice('USDC', 'USD'),
    ]);
    if (!(xlmUsd > 0) || !(usdcUsd > 0)) {
        throw new SavingsUnavailableError({
            message: 'Savings fee conversion is temporarily unavailable',
        });
    }
    return { xlmUsd: String(xlmUsd), usdcUsd: String(usdcUsd) } as const;
};

export const calculateSavingsFeeQuote = async (input: {
    blendFeeXlm: string;
    sourceTransferFeeUsd?: string | null;
}) => {
    const prices = await getSavingsFeePrices();
    return calculateSavingsFeeQuoteFromPrices({
        ...input,
        ...prices,
    });
};

/**
 * Quotes both transactions needed for a withdrawal: the sponsored Blend
 * transaction and the follow-up Stellar USDC transfer that collects the fee.
 * The latter must be included so Azza does not silently provide a free gas
 * allowance while charging the user in USDC.
 */
export const calculateWithdrawalFeeQuote = async (input: {
    blendFeeXlm: string;
    userAddressId: string;
    feePayerAddress: string;
}) => {
    const prices = await getSavingsFeePrices();
    const blendOnly = calculateSavingsFeeQuoteFromPrices({
        blendFeeXlm: input.blendFeeXlm,
        ...prices,
    });
    const usdcAsset = azzaWalletManager.searchAssets({
        network: 'Stellar',
        tokenName: 'USDC',
    })[0];
    if (!usdcAsset) {
        throw new SavingsUnavailableError({ message: 'Stellar USDC is not configured' });
    }
    const collectionFee = await getMasterWalletClient('Stellar').getWithdrawNetworkFee(
        input.userAddressId,
        {
            amount: blendOnly.estimatedFeeUsdc,
            address: input.feePayerAddress,
            assetId: getBlockradarAssetId(usdcAsset.listItemId),
        }
    );
    return {
        ...calculateSavingsFeeQuoteFromPrices({
            blendFeeXlm: input.blendFeeXlm,
            sourceTransferFeeUsd: collectionFee.networkFeeInUSD,
            ...prices,
        }),
        collectionNetworkFeeUsd: new Decimal(collectionFee.networkFeeInUSD).toFixed(7),
    } as const;
};

/** Quotes an inventory-backed cross-chain withdrawal. The user authorizes the
 * two sponsored Stellar transactions plus the destination treasury payout fee. */
export const calculateInventoryWithdrawalFeeQuote = async (input: {
    blendFeeXlm: string;
    sweepFeeXlm: string;
    destinationTransferFeeUsd: string;
}) => {
    const prices = await getSavingsFeePrices();
    return calculateSavingsFeeQuoteFromPrices({
        blendFeeXlm: new Decimal(input.blendFeeXlm).plus(input.sweepFeeXlm).toFixed(7),
        sourceTransferFeeUsd: input.destinationTransferFeeUsd,
        ...prices,
    });
};

export const requireSavingsFeePayer = async () => {
    const wallet = await getMasterWalletClient('Stellar').getMasterWallet({ bypassCache: true });
    if (!wallet.isActive || !wallet.address) {
        throw new SavingsUnavailableError({
            message: 'The Stellar master wallet is unavailable for savings fee sponsorship',
        });
    }
    return { walletId: wallet.id, address: wallet.address } as const;
};

export const requireFeePayerXlm = async (requiredXlm: string) => {
    const xlmAsset = azzaWalletManager.searchAssets({ network: 'Stellar', tokenName: 'XLM' })[0];
    if (!xlmAsset) {
        throw new SavingsUnavailableError({ message: 'Stellar XLM is not configured' });
    }
    const balance = await getMasterWalletClient('Stellar').getMasterWalletBalance(
        getBlockradarAssetId(xlmAsset.listItemId),
        { bypassCache: true }
    );
    if (new Decimal(balance.balance).lt(requiredXlm)) {
        throw new SavingsUnavailableError({
            message: 'Azza fee sponsorship is temporarily unavailable',
        });
    }
};

export const parsePositiveFeeCap = (value: string, label: string) => {
    try {
        const cap = new Decimal(value);
        if (cap.lte(0) || cap.decimalPlaces() > 7) throw new Error('invalid cap');
        return cap.toFixed(7);
    } catch {
        throw new SavingsUnavailableError({ message: `${label} is not configured` });
    }
};
