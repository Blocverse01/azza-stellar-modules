import BlockradarMasterWalletApiClient, {
    BlockradarMasterWalletApiClientConstructorParams,
} from '@/app/Blockradar/BlockradarMasterWalletApiClient';
import redis from '@/cache/redis';
import env from '@/constants/env';
import { AllSupportedBlockchains } from '@/resources/web3/core/blockchains';

const BASE_URL = env.BLOCKRADAR_API_BASE_URL;

const TESTNET_EVM_ADDRESS = '0x00000000000000000000000000000000a22a0003';
const TESTNET_SOLANA_ADDRESS = '';
const TESTNET_TRON_ADDRESS = '';
// Not provided by Blockradar yet — fetch the Stellar master wallet's account
// address before this network handles real swaps or fee-quote lookups.
const TESTNET_STELLAR_ADDRESS = '';

//////// @dev-notice - DO NOT EDIT or REPLACE
const MAINNET_EVM_ADDRESS = '0x00000000000000000000000000000000a22a0001';
const MAINNET_SOLANA_ADDRESS = '<mainnet-solana-master-wallet-address>';
const MAINNET_TRON_ADDRESS = '<mainnet-tron-master-wallet-address>';
// Not provided by Blockradar yet — fetch the Stellar master wallet's account
// address before this network handles real swaps or fee-quote lookups.
const MAINNET_STELLAR_ADDRESS = '';

const testnet__masterWalletApiConfig: Record<
    AllSupportedBlockchains,
    Pick<
        BlockradarMasterWalletApiClientConstructorParams,
        'masterWalletId' | 'apiKey' | 'walletAddress'
    >
> = {
    Base: {
        masterWalletId: '00000000-0000-4000-8000-000000000028',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Optimism: {
        masterWalletId: '00000000-0000-4000-8000-000000000029',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Tron: {
        masterWalletId: '00000000-0000-4000-8000-000000000030',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_TRON_ADDRESS,
    },
    Bep20: {
        masterWalletId: '00000000-0000-4000-8000-000000000031',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Solana: {
        masterWalletId: '00000000-0000-4000-8000-000000000032',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_SOLANA_ADDRESS,
    },
    Polygon: {
        masterWalletId: '00000000-0000-4000-8000-000000000033',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Ethereum: {
        masterWalletId: '00000000-0000-4000-8000-000000000034',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    AssetChain: {
        masterWalletId: '00000000-0000-4000-8000-000000000035',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Arbitrum: {
        masterWalletId: '00000000-0000-4000-8000-000000000036',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    // Blockradar dropped Lisk; keep the Record key, never query this wallet.
    Lisk: {
        masterWalletId: '',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Celo: {
        masterWalletId: '00000000-0000-4000-8000-000000000037',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
    Stellar: {
        masterWalletId: '00000000-0000-4000-8000-000000000038',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_STELLAR_ADDRESS,
    },
    Arc: {
        masterWalletId: '',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: TESTNET_EVM_ADDRESS,
    },
};
const mainnet__masterWalletApiConfig: Record<
    AllSupportedBlockchains,
    Pick<
        BlockradarMasterWalletApiClientConstructorParams,
        'masterWalletId' | 'apiKey' | 'walletAddress'
    >
> = {
    Base: {
        masterWalletId: '00000000-0000-4000-8000-000000000039',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Optimism: {
        masterWalletId: '00000000-0000-4000-8000-000000000040',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Tron: {
        masterWalletId: '00000000-0000-4000-8000-000000000041',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_TRON_ADDRESS,
    },
    Bep20: {
        masterWalletId: '00000000-0000-4000-8000-000000000042',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Solana: {
        masterWalletId: '00000000-0000-4000-8000-000000000043',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_SOLANA_ADDRESS,
    },
    Polygon: {
        masterWalletId: '00000000-0000-4000-8000-000000000044',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Ethereum: {
        masterWalletId: '00000000-0000-4000-8000-000000000045',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    AssetChain: {
        masterWalletId: '00000000-0000-4000-8000-000000000046',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Arbitrum: {
        masterWalletId: '00000000-0000-4000-8000-000000000047',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    // Blockradar dropped Lisk; keep the Record key, never query this wallet.
    Lisk: {
        masterWalletId: '',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Celo: {
        masterWalletId: '00000000-0000-4000-8000-000000000048',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
    Stellar: {
        masterWalletId: '00000000-0000-4000-8000-000000000049',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_STELLAR_ADDRESS,
    },
    Arc: {
        masterWalletId: '00000000-0000-4000-8000-000000000050',
        apiKey: env.BLOCKRADAR_MASTER_WALLET_API_KEY,
        walletAddress: MAINNET_EVM_ADDRESS,
    },
};

export const masterWalletApiConfig =
    env.WEB3_ENVIRONMENT === 'testnet'
        ? testnet__masterWalletApiConfig
        : mainnet__masterWalletApiConfig;

const masterWalletClients: Map<AllSupportedBlockchains, BlockradarMasterWalletApiClient> =
    new Map();

export const getMasterWalletClient = (
    blockchain: AllSupportedBlockchains
): BlockradarMasterWalletApiClient => {
    if (!masterWalletClients.has(blockchain)) {
        const client = new BlockradarMasterWalletApiClient(getMasterWalletConfig(blockchain));
        masterWalletClients.set(blockchain, client);
    }

    return masterWalletClients.get(blockchain)!;
};

export const getMasterWalletConfig = (
    blockchain: AllSupportedBlockchains
): BlockradarMasterWalletApiClientConstructorParams => {
    const config = masterWalletApiConfig[blockchain];
    if (!config) {
        throw new MissingConfigError(blockchain);
    }
    return {
        ...config,
        baseUrl: BASE_URL,
        redis,
    };
};

class MissingConfigError extends Error {
    constructor(blockchain: AllSupportedBlockchains) {
        super(`No master wallet config found for blockchain: ${blockchain}`);
        this.name = 'MissingConfigError';
    }
}
