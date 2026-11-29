import { AssetInteractiveButtonIds, ExploreAssetActions } from '@/app/WhatsAppBot/WhatsAppBotType';
import env from '@/constants/env';
import { AllSupportedBlockchains } from '@/resources/web3/core/blockchains';

// For testnet tokens, it's best to deploy a mock token on the intended network to ensure available supply.
// Especially when there's no official faucet for such token.

export enum TokenAddresses {
    /**
     * Polygon Asset Addresses
     */
    // USDC
    USDC_MATIC_MAINNET = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    USDC_MATIC_TESTNET = '0x41e94eb019c0762f9bfcf9fb1e58725bfb0e7582',

    // USDT
    USDT_MATIC_MAINNET = '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    USDT_MATIC_TESTNET = '0x1616d425Cd540B256475cBfb604586C8598eC0FB',

    /**
     * Base Asset Addresses
     */
    // USDC
    USDC_BASE_MAINNET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    USDC_BASE_TESTNET = '0x036CbD53842c5426634e7929541eC2318f3dCF7e',

    // cNGN
    CNGN_BASE_MAINNET = '0x46C85152bFe9f96829aA94755D9f915F9B10EF5F',
    CNGN_BASE_TESTNET = '0xEFdF04BAfE0ebabb5F5cD9e3f36564f51CFe1530',
    //0x7E29CF1D8b1F4c847D0f821b79dDF6E67A5c11F8

    /**
     * Ethereum Asset Addresses
     */
    // USDC
    USDC_ETH_MAINNET = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    USDC_ETH_SEPOLIA_TESTNET = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',

    // USDT
    USDT_ETH_MAINNET = '0xdac17f958d2ee523a2206206994597c13d831ec7',
    USDT_ETH_SEPOLIA_TESTNET = '0x7169D38820dfd117C3FA1f22a697dBA58d90BA06',

    /**
     * Optimism Asset Addresses
     */
    // USDC
    USDC_OPTIMISM_MAINNET = '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    USDC_OPTIMISM_SEPOLIA_TESTNET = '0x5fd84259d66Cd46123540766Be93DFE6D43130D7',

    // USDT
    USDT_OPTIMISM_MAINNET = '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58',
    USDT_OPTIMISM_SEPOLIA_TESTNET = '0xf884B63217D3427677c7b045370Bb269FabF1FA7',

    // OP
    OP_OPTIMISM_MAINNET = '0x4200000000000000000000000000000000000042',
    OP_OPTIMISM_SEPOLIA_TESTNET = '0x62c021e584702C40D0c14923ba6934791a8DaaD3',

    /**
     * Tron Asset Addresses
     */
    // USDT
    USDT_TRON_MAINNET = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    USDT_TRON_TESTNET = 'TWy8FMyiDX3UAmU2RMpLTUEUWpjc84M3RF',

    /**
     * Solana Asset Addresses
     */
    // USDC
    USDC_SOLANA_MAINNET = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    USDC_SOLANA_TESTNET = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',

    // USDT
    USDT_SOLANA_MAINNET = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    USDT_SOLANA_TESTNET = 'EJwZgeZrdC8TXTQbQBoL6bfuAnFUUy1PVCMB4DYPzVaS',

    /**
     * BEP20 Asset Addresses
     */
    // USDC
    USDC_BEP20_MAINNET = '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
    USDC_BEP20_TESTNET = '0x64544969ed7EBf5f083679233325356EbE738930',

    // USDT
    USDT_BEP20_MAINNET = '0x55d398326f99059fF775485246999027B3197955',
    USDT_BEP20_TESTNET = '0x337610d27c682E347C9cD60BD4b3b107C9d34dDd',
    CNGN_BEP20_MAINNET = '0xa8AEA66B361a8d53e8865c62D142167Af28Af058',
    CNGN_BEP20_TESTNET = '',

    /**
     * Asset Chain Asset Addresses
     */
    // USDC
    USDC_ASSET_CHAIN_MAINNET = '0x2B7C1342Cc64add10B2a79C8f9767d2667DE64B2',
    USDC_ASSET_CHAIN_TESTNET = '0x39C6b75fAeAb6B54541BE34860AE6250263377e9',

    // USDT
    USDT_ASSET_CHAIN_MAINNET = '0x26E490d30e73c36800788DC6d6315946C4BbEa24',
    USDT_ASSET_CHAIN_TESTNET = '0x04f868C5b3F0A100a207c7e9312946cC2c48a7a3',

    /**
     * Arbitrum Asset Addresses
     */
    // USDC
    USDC_ARBITRUM_MAINNET = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    USDC_ARBITRUM_TESTNET = '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',

    // USDT
    USDT_ARBITRUM_MAINNET = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
    USDT_ARBITRUM_TESTNET = '0x30fa2fbe15c1eadfbef28c188b7b8dbd3c1ff2eb',

    /**
     * LISK Asset Addresses
     */
    // USDC
    USDC_LISK_MAINNET = '0xF242275d3a6527d877f2c927a82D9b057609cc71',
    USDC_LISK_SEPOLIA_TESTNET = '0x0E82fDDAd51cc3ac12b69761C45bBCB9A2Bf3C83',

    // USDT
    USDT_LISK_MAINNET = '0x05D032ac25d322df992303dCa074EE7392C117b9',
    USDT_LISK_SEPOLIA_TESTNET = '',

    /**
     * CELO Asset Addresses
     */
    // USDC
    USDC_CELO_MAINNET = '0xcebA9300f2b948710d2653dD7B07f33A8B32118C',
    USDC_CELO_ALFAJORES_TESTNET = '0x2F25deB3848C207fc8E0c34035B3Ba7fC157602B',

    // USDT
    USDT_CELO_MAINNET = '0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e',
    USDT_CELO_ALFAJORES_TESTNET = '',

    //cUSD
    CUSD_CELO_MAINNET = '0x765de816845861e75a25fca122bb6898b8b1282a',
    CUSD_CELO_ALFAJORES_TESTNET = '0x874069fa1eb16d44d622f2e0ca25eea172369bc1',

    //CELO
    CELO_CELO = '0x471EcE3750Da237f93B8E339c536989b8978a438',

    /**
     * Stellar Asset Addresses
     * Stored as the "CODE:ISSUER" compound form — matches how Blockradar reports these assets.
     */
    // USDC
    USDC_STELLAR_MAINNET = 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    USDC_STELLAR_TESTNET = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',

    // EURC
    EURC_STELLAR_MAINNET = 'EURC:GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2',
    EURC_STELLAR_TESTNET = 'EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO',

    /**
     * Arc Asset Addresses
     * Native gas USDC and ERC-20 USDC are the same balance.
     */
    USDC_ARC_MAINNET = '0x3600000000000000000000000000000000000000',
    USDC_ARC_TESTNET = '0x3600000000000000000000000000000000000000',
}

export enum TokenNames {
    USDT = 'USDT',
    USDC = 'USDC',
    POL = 'MATIC',
    ETH = 'ETH',
    SOL = 'SOL',
    OP = 'OP',
    TRX = 'TRX',
    CELO = 'CELO',
    CNGN = 'cNGN',
    BNB = 'BNB',
    CUSD = 'cUSD',
    XLM = 'XLM',
    EURC = 'EURC',
}

export const TokenIconURIs: Record<string, string> = {
    USDT: 'https://cryptologos.cc/logos/tether-usdt-logo.svg',
    USDC: 'https://cryptologos.cc/logos/usd-coin-usdc-logo.svg',
};

export type AssetConfig = {
    tokenAddress: string;
    tokenName: TokenNames | string;
    listItemId: AssetInteractiveButtonIds;
    network: AllSupportedBlockchains;
    supportedAssetActions: ExploreAssetActions[];
    showOnAssetsMenu?: boolean;
    isNative?: boolean;
    whitelistedSellCurrencies?: string[];
};

const ALL_ASSET_ACTIONS: ExploreAssetActions[] = Object.values(ExploreAssetActions);

// Asset Configurations
// Polygon Assets
/// ============== USDC ==============
export const usdcPolygonConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_MATIC_TESTNET
            : TokenAddresses.USDC_MATIC_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_POLYGON,
    network: 'Polygon' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtPolygonConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_MATIC_TESTNET
            : TokenAddresses.USDT_MATIC_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_POLYGON,
    network: 'Polygon' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== MATIC ==============
export const polConfig = {
    tokenName: TokenNames.POL,
    listItemId: AssetInteractiveButtonIds.POL_POLYGON,
    tokenAddress: 'POL',
    network: 'Polygon' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;

// Base Assets
/// ============== USDC ==============
export const usdcBaseConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_BASE_TESTNET
            : TokenAddresses.USDC_BASE_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_BASE,
    network: 'Base' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// =============== CNGN =================
export const cngnBaseConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.CNGN_BASE_TESTNET
            : TokenAddresses.CNGN_BASE_MAINNET,
    tokenName: TokenNames.CNGN,
    listItemId: AssetInteractiveButtonIds.CNGN_BASE,
    network: 'Base',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.BUY_ASSET,
        ExploreAssetActions.PAY,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== ETH ==============
export const ethBaseConfig = {
    tokenName: TokenNames.ETH,
    listItemId: AssetInteractiveButtonIds.ETH_BASE,
    tokenAddress: 'ETH',
    network: 'Base' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;

// Ethereum Assets
/// ============== USDC ==============
export const usdcEthConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_ETH_SEPOLIA_TESTNET
            : TokenAddresses.USDC_ETH_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_ETH,
    network: 'Ethereum' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtEthConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_ETH_SEPOLIA_TESTNET
            : TokenAddresses.USDT_ETH_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_ETH,
    network: 'Ethereum' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== ETH ==============
export const ethEthereumConfig = {
    tokenName: TokenNames.ETH,
    listItemId: AssetInteractiveButtonIds.ETH_ETHEREUM,
    tokenAddress: 'ETH',
    network: 'Ethereum' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;

/////////////////////
// Optimism Assets
/////////////////////
/// ============ USDC ==============
export const usdcOptimismConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_OPTIMISM_SEPOLIA_TESTNET
            : TokenAddresses.USDC_OPTIMISM_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_OPTIMISM,
    network: 'Optimism' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtOptimismConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_OPTIMISM_SEPOLIA_TESTNET
            : TokenAddresses.USDT_OPTIMISM_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_OPTIMISM,
    network: 'Optimism' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== ETH ==============
export const ethOptimismConfig = {
    tokenName: TokenNames.ETH,
    listItemId: AssetInteractiveButtonIds.ETH_OPTIMISM,
    tokenAddress: 'ETH',
    network: 'Optimism',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;
/// ============== OP ==============
export const opOptimismConfig = {
    tokenName: TokenNames.OP,
    listItemId: AssetInteractiveButtonIds.OP_OPTIMISM,
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.OP_OPTIMISM_SEPOLIA_TESTNET
            : TokenAddresses.OP_OPTIMISM_MAINNET,
    network: 'Optimism',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
} satisfies AssetConfig;

// Tron Assets
/// ============== USDT ==============
export const usdtTronConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_TRON_TESTNET
            : TokenAddresses.USDT_TRON_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_TRON,
    network: 'Tron' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== TRX ==============
export const trxTronConfig = {
    tokenAddress: 'TRX',
    tokenName: TokenNames.TRX,
    listItemId: AssetInteractiveButtonIds.TRX,
    network: 'Tron' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;

// Solana Assets
/// ============== SOL ==============
export const solConfig = {
    tokenName: TokenNames.SOL,
    listItemId: AssetInteractiveButtonIds.SOL,
    tokenAddress: 'SOL',
    network: 'Solana' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;
/// ============== USDC ==============
export const usdcSolanaConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_SOLANA_TESTNET
            : TokenAddresses.USDC_SOLANA_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_SOLANA,
    network: 'Solana' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtSolanaConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_SOLANA_TESTNET
            : TokenAddresses.USDT_SOLANA_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_SOLANA,
    network: 'Solana' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;

// BEP20 Assets
/// ============== USDC ==============
// Binance-Peg USDC at 0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d is 18 decimals.
// Blockradar deposit.success `amount` is already human units — do not scale as 6dp Circle USDC.
export const usdcBep20Config = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_BEP20_TESTNET
            : TokenAddresses.USDC_BEP20_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_BEP20,
    network: 'Bep20',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtBep20Config = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_BEP20_TESTNET
            : TokenAddresses.USDT_BEP20_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_BEP20,
    network: 'Bep20',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;

export const bnbConfig = {
    tokenName: TokenNames.BNB,
    listItemId: AssetInteractiveButtonIds.BNB_BEP20,
    tokenAddress: 'BNB',
    network: 'Bep20' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;
/// =============== CNGN =================
export const cngnBep20Config = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.CNGN_BEP20_TESTNET
            : TokenAddresses.CNGN_BEP20_MAINNET,
    tokenName: TokenNames.CNGN,
    listItemId: AssetInteractiveButtonIds.CNGN_BEP20,
    network: 'Bep20',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.BUY_ASSET,
        ExploreAssetActions.PAY,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: true,
} satisfies AssetConfig;

// Asset Chain Assets
/// ============== USDC ==============
export const usdcAssetChainConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_ASSET_CHAIN_TESTNET
            : TokenAddresses.USDC_ASSET_CHAIN_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_ASSET_CHAIN,
    network: 'AssetChain',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtAssetChainConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_ASSET_CHAIN_TESTNET
            : TokenAddresses.USDT_ASSET_CHAIN_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_ASSET_CHAIN,
    network: 'AssetChain',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
} satisfies AssetConfig;
// Arbitrum Assets
/// ============== USDC ==============
export const usdcArbitrumConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_ARBITRUM_TESTNET
            : TokenAddresses.USDC_ARBITRUM_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_ARBITRUM,
    network: 'Arbitrum',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
        ExploreAssetActions.BUY_ASSET,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtArbitrumConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_ARBITRUM_TESTNET
            : TokenAddresses.USDT_ARBITRUM_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_ARBITRUM,
    network: 'Arbitrum',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
        ExploreAssetActions.BUY_ASSET,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== ETH ==============
export const ethArbitrumConfig = {
    tokenName: TokenNames.ETH,
    listItemId: AssetInteractiveButtonIds.ETH_ARBITRUM,
    tokenAddress: 'ETH',
    network: 'Arbitrum',
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;
// Lisk Assets
/// ============== USDC ==============
export const usdcLiskConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_LISK_SEPOLIA_TESTNET
            : TokenAddresses.USDC_LISK_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_LISK,
    network: 'Lisk',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtLiskConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_LISK_SEPOLIA_TESTNET
            : TokenAddresses.USDT_LISK_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_LISK,
    network: 'Lisk',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: false,
} satisfies AssetConfig;
// ============== ETH ==============
export const ethLiskConfig = {
    tokenName: TokenNames.ETH,
    listItemId: AssetInteractiveButtonIds.ETH_LISK,
    tokenAddress: 'ETH',
    network: 'Lisk' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;
// CELO Assets
/// ============== USDC ==============
export const usdcCeloConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_CELO_ALFAJORES_TESTNET
            : TokenAddresses.USDC_CELO_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_CELO,
    network: 'Celo',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== USDT ==============
export const usdtCeloConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDT_CELO_ALFAJORES_TESTNET
            : TokenAddresses.USDT_CELO_MAINNET,
    tokenName: TokenNames.USDT,
    listItemId: AssetInteractiveButtonIds.USDT_CELO,
    network: 'Celo',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: false,
} satisfies AssetConfig;
/// ============== CUSD ==============
export const cUSDCeloConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.CUSD_CELO_ALFAJORES_TESTNET
            : TokenAddresses.CUSD_CELO_MAINNET,
    tokenName: TokenNames.CUSD,
    listItemId: AssetInteractiveButtonIds.CUSD_CELO,
    network: 'Celo',
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: false,
} satisfies AssetConfig;
// ============== CELO ==============
export const celoConfig = {
    tokenName: TokenNames.CELO,
    listItemId: AssetInteractiveButtonIds.CELO_CELO,
    tokenAddress: 'CELO',
    network: 'Celo' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;

// Stellar Assets
/// ============== XLM ==============
export const xlmStellarConfig = {
    tokenName: TokenNames.XLM,
    listItemId: AssetInteractiveButtonIds.XLM_STELLAR,
    tokenAddress: 'XLM',
    network: 'Stellar' as const,
    supportedAssetActions: [
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.DEPOSIT,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: false,
    isNative: true,
} satisfies AssetConfig;
/// ============== USDC ==============
export const usdcStellarConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_STELLAR_TESTNET
            : TokenAddresses.USDC_STELLAR_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_STELLAR,
    network: 'Stellar' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;
/// ============== EURC ==============
export const eurcStellarConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.EURC_STELLAR_TESTNET
            : TokenAddresses.EURC_STELLAR_MAINNET,
    tokenName: TokenNames.EURC,
    listItemId: AssetInteractiveButtonIds.EURC_STELLAR,
    network: 'Stellar' as const,
    supportedAssetActions: ALL_ASSET_ACTIONS,
    showOnAssetsMenu: true,
} satisfies AssetConfig;

// Arc Assets
/// ============== USDC (native gas — single row, not a separate ERC-20) ==============
export const usdcArcConfig = {
    tokenAddress:
        env.WEB3_ENVIRONMENT === 'testnet'
            ? TokenAddresses.USDC_ARC_TESTNET
            : TokenAddresses.USDC_ARC_MAINNET,
    tokenName: TokenNames.USDC,
    listItemId: AssetInteractiveButtonIds.USDC_ARC,
    network: 'Arc' as const,
    supportedAssetActions: [
        ExploreAssetActions.DEPOSIT,
        ExploreAssetActions.WITHDRAW_ASSET,
        ExploreAssetActions.SELL_ASSET,
        ExploreAssetActions.PAY,
        ExploreAssetActions.BUY_ASSET,
    ] as ExploreAssetActions[],
    showOnAssetsMenu: true,
    isNative: true,
} satisfies AssetConfig;
