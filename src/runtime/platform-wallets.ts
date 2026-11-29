import AzzaWalletManager from '@/app/AzzaWalletManager';
import BlockradarWalletProvider from '@/app/AzzaWalletManager/providers/blockradar/BlockradarWalletProvider';
import {
    getBlockradarAssetId,
    getPlatformAssetId,
} from '@/app/AzzaWalletManager/providers/blockradar/resources/assets';
import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import env from '@/constants/env';
import logger from '@/resources/logger/logtail';
import {
    AllSupportedBlockchains,
    isEvmCompatibleBlockchain,
} from '@/resources/web3/core/blockchains';
import {
    assetsWithRequiredBlockradarConfig,
    blockchainsEnabledOnBlockradar,
} from '@/runtime/blockradar';

export type PlatformAddressIdNetworkTag = 'evm' | 'solana' | 'tron' | 'stellar';
export type PlatformAddressUserIdPrefix =
    | 'onramp-payout'
    | 'offramp-hot-wallet'
    | 'cashback-payout'
    | 'agent-payout'
    | 'partner-payout'
    | 'incentives-payout'
    | 'savings-hot-wallet';

export type PlatformAddressIdKey = `${PlatformAddressUserIdPrefix}-${PlatformAddressIdNetworkTag}`;

export const ONRAMP_VIRTUAL_ACCOUNT_WALLET_ID = '00000000-0000-4000-8000-000000000004';

const mainnet__PlatformAddressIdRecords: Record<PlatformAddressIdKey, string> = {
    //////////////////////
    // ONRAMP
    //////////////////////
    'onramp-payout-evm': '00000000-0000-4000-8000-000000000005',
    'onramp-payout-solana': '00000000-0000-4000-8000-000000000006',
    'onramp-payout-tron': '00000000-0000-4000-8000-000000000007',
    'onramp-payout-stellar': '00000000-0000-4000-8000-000000000008',

    //////////////////////
    // OFFRAMP
    //////////////////////
    // Overridable for the EVM hot wallet rotation; falls back to the current wallet when unset.
    'offramp-hot-wallet-evm':
        env.OFFRAMP_HOT_WALLET_EVM_ID || '00000000-0000-4000-8000-000000000009',
    'offramp-hot-wallet-solana': '00000000-0000-4000-8000-000000000010',
    'offramp-hot-wallet-tron': '00000000-0000-4000-8000-000000000011',
    'offramp-hot-wallet-stellar': '00000000-0000-4000-8000-000000000012',

    //////////////////////
    // CASHBACK
    //////////////////////
    'cashback-payout-evm': '00000000-0000-4000-8000-000000000013',
    'cashback-payout-tron': '', // Added to respect the type rule, not needed at the moment
    'cashback-payout-solana': '00000000-0000-4000-8000-000000000014',
    'cashback-payout-stellar': '',

    //////////////////////
    // AGENT
    //////////////////////
    'agent-payout-evm': '00000000-0000-4000-8000-000000000015',
    'agent-payout-tron': '', // not created yet,
    'agent-payout-solana': '', // not created yet,
    'agent-payout-stellar': '',

    //////////////////////
    // MARKETING PARTNERS
    //////////////////////
    'partner-payout-evm': '', // not created yet — required before enabling PARTNER_REWARD_PAYOUT
    'partner-payout-tron': '', // not created yet,
    'partner-payout-solana': '', // not created yet,
    'partner-payout-stellar': '',

    //////////////////////
    // INCENTIVES
    //////////////////////
    // Dedicated incentives-claims treasury
    // see fx/incentives/claims/CryptoPayoutPort.ts file header.
    'incentives-payout-evm': '00000000-0000-4000-8000-000000000016',
    'incentives-payout-tron': '00000000-0000-4000-8000-000000000017',
    'incentives-payout-solana': '00000000-0000-4000-8000-000000000018',
    'incentives-payout-stellar': '00000000-0000-4000-8000-000000000019',

    //////////////////////
    // SAVINGS — Stellar is the prefunded inventory treasury. Non-Stellar entries
    // are the same-chain collection treasuries for inventory-backed deposits.
    //////////////////////
    // Deployment-specific Blockradar IDs are supplied through the savings env config.
    'savings-hot-wallet-stellar': env.BLEND_SAVINGS_STELLAR_TREASURY_ADDRESS_ID,
    'savings-hot-wallet-evm': env.BLEND_SAVINGS_EVM_TREASURY_ADDRESS_ID,
    'savings-hot-wallet-tron': env.BLEND_SAVINGS_TRON_TREASURY_ADDRESS_ID,
    'savings-hot-wallet-solana': env.BLEND_SAVINGS_SOLANA_TREASURY_ADDRESS_ID,
};
const testnet__PlatformAddressIdRecords: Record<PlatformAddressIdKey, string> = {
    'onramp-payout-evm': '00000000-0000-4000-8000-000000000020',
    'onramp-payout-solana': '00000000-0000-4000-8000-000000000021',
    'onramp-payout-tron': '00000000-0000-4000-8000-000000000022',
    'offramp-hot-wallet-evm': '00000000-0000-4000-8000-000000000023',
    'offramp-hot-wallet-solana': '00000000-0000-4000-8000-000000000024',
    'offramp-hot-wallet-tron': '00000000-0000-4000-8000-000000000025',
    'cashback-payout-evm': '00000000-0000-4000-8000-000000000026',
    'cashback-payout-tron': '', // Added to respect the type rule, not needed at the moment
    'cashback-payout-solana': '', // Added to respect the type rule, not needed at the moment
    'agent-payout-evm': '00000000-0000-4000-8000-000000000027',
    'agent-payout-tron': '', // not created yet,
    'agent-payout-solana': '', // not created yet,
    'partner-payout-evm': '', // not created yet — required before enabling PARTNER_REWARD_PAYOUT
    'partner-payout-tron': '', // not created yet,
    'partner-payout-solana': '', // not created yet,
    // See mainnet block above — not yet provisioned on testnet either.
    'incentives-payout-evm': '',
    'incentives-payout-tron': '',
    'incentives-payout-solana': '',
    // Stellar platform/treasury wallets — not yet provisioned in Blockradar.
    // Buy/sell for Stellar assets cannot go live until these are filled in.
    'onramp-payout-stellar': '',
    'offramp-hot-wallet-stellar': '',
    'cashback-payout-stellar': '',
    'agent-payout-stellar': '',
    'partner-payout-stellar': '',
    'incentives-payout-stellar': '',
    'savings-hot-wallet-stellar': env.BLEND_SAVINGS_STELLAR_TREASURY_ADDRESS_ID,
    'savings-hot-wallet-evm': env.BLEND_SAVINGS_EVM_TREASURY_ADDRESS_ID,
    'savings-hot-wallet-tron': env.BLEND_SAVINGS_TRON_TREASURY_ADDRESS_ID,
    'savings-hot-wallet-solana': env.BLEND_SAVINGS_SOLANA_TREASURY_ADDRESS_ID,
};

export const getNetworkTag = (network: AllSupportedBlockchains) => {
    return isEvmCompatibleBlockchain(network)
        ? ('evm' as const)
        : (network.toLowerCase() as PlatformAddressIdNetworkTag);
};

export const composePlatformAddressIdKey = (
    platformUserIdPrefix: PlatformAddressUserIdPrefix,
    network: AllSupportedBlockchains
) => {
    const networkTag = getNetworkTag(network);

    return `${platformUserIdPrefix}-${networkTag}` satisfies PlatformAddressIdKey;
};

export const peekPlatformAddressId = (
    platformUserIdPrefix: PlatformAddressUserIdPrefix,
    network: AllSupportedBlockchains
): string => {
    const source =
        env.WEB3_ENVIRONMENT === 'mainnet'
            ? mainnet__PlatformAddressIdRecords
            : testnet__PlatformAddressIdRecords;

    return source[composePlatformAddressIdKey(platformUserIdPrefix, network)] ?? '';
};

export const getPlatformAddressId = (
    platformUserIdPrefix: PlatformAddressUserIdPrefix,
    network: AllSupportedBlockchains
) => Promise.resolve(peekPlatformAddressId(platformUserIdPrefix, network));

const platformWalletProvider = new BlockradarWalletProvider({
    dataSources: {
        platformAssetConfigs: () => assetsWithRequiredBlockradarConfig,
        supportedNetworks: () => blockchainsEnabledOnBlockradar,
        blockradarAssetId: getBlockradarAssetId,
        blockradarMasterWalletClient: getMasterWalletClient,
        userAddressId: (platformUserIdPrefix: string, network: AllSupportedBlockchains) =>
            getPlatformAddressId(platformUserIdPrefix as PlatformAddressUserIdPrefix, network),
        platformAssetId: getPlatformAssetId,
    },
    networkUtils: {
        isEvmCompatibleBlockchain,
    },
    logger: logger,
});
const platformWalletManager = new AzzaWalletManager(platformWalletProvider);

export default platformWalletManager;
