import { AssetInteractiveButtonIds } from '@/app/WhatsAppBot/WhatsAppBotType';
import env from '@/constants/env';

const testnet__blockradarAssetIdMap: Record<string, string> = {
    [AssetInteractiveButtonIds.USDC_ETH]: '00000000-0000-4000-8000-000000000051',
    [AssetInteractiveButtonIds.ETH_ETHEREUM]: '00000000-0000-4000-8000-000000000052',
    [AssetInteractiveButtonIds.USDT_BEP20]: '00000000-0000-4000-8000-000000000053',
    [AssetInteractiveButtonIds.BNB_BEP20]: '00000000-0000-4000-8000-000000000054',
    [AssetInteractiveButtonIds.USDC_POLYGON]: '00000000-0000-4000-8000-000000000055',
    [AssetInteractiveButtonIds.POL_POLYGON]: '00000000-0000-4000-8000-000000000056',
    [AssetInteractiveButtonIds.USDT_TRON]: '00000000-0000-4000-8000-000000000057',
    [AssetInteractiveButtonIds.TRX]: '00000000-0000-4000-8000-000000000058',
    [AssetInteractiveButtonIds.USDC_BASE]: '00000000-0000-4000-8000-000000000059',
    [AssetInteractiveButtonIds.ETH_BASE]: '00000000-0000-4000-8000-000000000060',
    [AssetInteractiveButtonIds.USDC_OPTIMISM]: '00000000-0000-4000-8000-000000000061',
    [AssetInteractiveButtonIds.ETH_OPTIMISM]: '00000000-0000-4000-8000-000000000062',
    [AssetInteractiveButtonIds.SOL]: '00000000-0000-4000-8000-000000000063',
    [AssetInteractiveButtonIds.USDC_SOLANA]: '00000000-0000-4000-8000-000000000064',
    [AssetInteractiveButtonIds.ETH_ARBITRUM]: '00000000-0000-4000-8000-000000000065',
    [AssetInteractiveButtonIds.USDT_ARBITRUM]: '00000000-0000-4000-8000-000000000066',
    [AssetInteractiveButtonIds.USDC_ARBITRUM]: '00000000-0000-4000-8000-000000000067',
    [AssetInteractiveButtonIds.USDC_CELO]: '00000000-0000-4000-8000-000000000068',
    [AssetInteractiveButtonIds.CELO_CELO]: '00000000-0000-4000-8000-000000000069',
    [AssetInteractiveButtonIds.CUSD_CELO]: '00000000-0000-4000-8000-000000000070',
    [AssetInteractiveButtonIds.CNGN_BASE]: '00000000-0000-4000-8000-000000000071',
    [AssetInteractiveButtonIds.XLM_STELLAR]: '00000000-0000-4000-8000-000000000072',
    [AssetInteractiveButtonIds.EURC_STELLAR]: '00000000-0000-4000-8000-000000000073',
    [AssetInteractiveButtonIds.USDC_STELLAR]: '00000000-0000-4000-8000-000000000074',
};

const mainnet__blockradarAssetIdMap: Record<string, string> = {
    [AssetInteractiveButtonIds.USDC_ETH]: '00000000-0000-4000-8000-000000000075',
    [AssetInteractiveButtonIds.USDT_ETH]: '00000000-0000-4000-8000-000000000076',
    [AssetInteractiveButtonIds.ETH_ETHEREUM]: '00000000-0000-4000-8000-000000000077',
    [AssetInteractiveButtonIds.USDC_BEP20]: '00000000-0000-4000-8000-000000000078',
    [AssetInteractiveButtonIds.USDT_BEP20]: '00000000-0000-4000-8000-000000000079',
    [AssetInteractiveButtonIds.BNB_BEP20]: '00000000-0000-4000-8000-000000000080',
    [AssetInteractiveButtonIds.USDC_POLYGON]: '00000000-0000-4000-8000-000000000081',
    [AssetInteractiveButtonIds.USDT_POLYGON]: '00000000-0000-4000-8000-000000000082',
    [AssetInteractiveButtonIds.POL_POLYGON]: '00000000-0000-4000-8000-000000000083',
    [AssetInteractiveButtonIds.USDT_TRON]: '00000000-0000-4000-8000-000000000084',
    [AssetInteractiveButtonIds.TRX]: '00000000-0000-4000-8000-000000000085',
    [AssetInteractiveButtonIds.USDC_BASE]: '00000000-0000-4000-8000-000000000086',
    [AssetInteractiveButtonIds.USDT_BASE]: '00000000-0000-4000-8000-000000000087',
    [AssetInteractiveButtonIds.ETH_BASE]: '00000000-0000-4000-8000-000000000088',
    [AssetInteractiveButtonIds.USDC_OPTIMISM]: '00000000-0000-4000-8000-000000000089',
    [AssetInteractiveButtonIds.USDT_OPTIMISM]: '00000000-0000-4000-8000-000000000090',
    [AssetInteractiveButtonIds.ETH_OPTIMISM]: '00000000-0000-4000-8000-000000000091',
    [AssetInteractiveButtonIds.USDC_SOLANA]: '00000000-0000-4000-8000-000000000092',
    [AssetInteractiveButtonIds.USDT_SOLANA]: '00000000-0000-4000-8000-000000000093',
    [AssetInteractiveButtonIds.SOL]: '00000000-0000-4000-8000-000000000094',
    [AssetInteractiveButtonIds.USDT_ASSET_CHAIN]: '00000000-0000-4000-8000-000000000095',
    [AssetInteractiveButtonIds.USDC_ASSET_CHAIN]: '00000000-0000-4000-8000-000000000096',
    [AssetInteractiveButtonIds.ETH_ARBITRUM]: '00000000-0000-4000-8000-000000000065',
    [AssetInteractiveButtonIds.USDT_ARBITRUM]: '00000000-0000-4000-8000-000000000066',
    [AssetInteractiveButtonIds.USDC_ARBITRUM]: '00000000-0000-4000-8000-000000000067',
    [AssetInteractiveButtonIds.USDT_CELO]: '00000000-0000-4000-8000-000000000097',
    [AssetInteractiveButtonIds.USDC_CELO]: '00000000-0000-4000-8000-000000000098',
    [AssetInteractiveButtonIds.CUSD_CELO]: '00000000-0000-4000-8000-000000000099',
    [AssetInteractiveButtonIds.CELO_CELO]: '00000000-0000-4000-8000-000000000100',
    [AssetInteractiveButtonIds.CNGN_BEP20]: '00000000-0000-4000-8000-000000000101',
    [AssetInteractiveButtonIds.CNGN_BASE]: '00000000-0000-4000-8000-000000000102',
    [AssetInteractiveButtonIds.XLM_STELLAR]: '00000000-0000-4000-8000-000000000103',
    [AssetInteractiveButtonIds.EURC_STELLAR]: '00000000-0000-4000-8000-000000000104',
    [AssetInteractiveButtonIds.USDC_STELLAR]: '00000000-0000-4000-8000-000000000105',
    [AssetInteractiveButtonIds.USDC_ARC]: '00000000-0000-4000-8000-000000000106',
};

const blockradarAssetIdMap =
    env.WEB3_ENVIRONMENT === 'mainnet'
        ? mainnet__blockradarAssetIdMap
        : testnet__blockradarAssetIdMap;

export const getBlockradarAssetId = (assetId: string): string => {
    const blockradarAssetId = blockradarAssetIdMap[assetId];

    if (!blockradarAssetId) {
        throw new Error(`Blockradar asset id not found for asset id: ${assetId}`);
    }

    return blockradarAssetId;
};

export const getPlatformAssetId = (blockradarAssetId: string): string | null => {
    return (
        Object.keys(blockradarAssetIdMap).find(
            (key) => blockradarAssetIdMap[key] === blockradarAssetId
        ) ?? null
    );
};

export const hasBlockradarAssetId = (assetId: string): boolean => {
    return !!blockradarAssetIdMap[assetId];
};

export const listMappedBlockradarAssets = (): ReadonlyArray<{
    listItemId: string;
    blockradarAssetId: string;
}> =>
    Object.entries(blockradarAssetIdMap).map(([listItemId, blockradarAssetId]) => ({
        listItemId,
        blockradarAssetId,
    }));
