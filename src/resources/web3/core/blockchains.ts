import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import FeatureFlagService from '@/app/FeatureFlag/FeatureFlagService';
import { z } from 'zod';

export const EVM_BLOCKCHAINS = [
    'Base',
    'Optimism',
    'Polygon',
    'Ethereum',
    'Bep20',
    'AssetChain',
    'Arbitrum',
    'Lisk',
    'Celo',
    'Arc',
] as const;
export const NON_EVM_BLOCKCHAINS = ['Solana', 'Tron', 'Stellar'] as const;
export const SUPPORTED_BLOCKCHAINS = [...EVM_BLOCKCHAINS, ...NON_EVM_BLOCKCHAINS] as const;
export const ZERO_FEE_CHAINS = ['Solana', 'Base', 'Lisk', 'Bep20'] as const;

export const supportedBlockchainChainSchema = z.enum(SUPPORTED_BLOCKCHAINS);
const evmChainSchema = z.enum(EVM_BLOCKCHAINS);
const nonEvmChainSchema = z.enum(NON_EVM_BLOCKCHAINS);
const zeroFeeChains = z.enum(ZERO_FEE_CHAINS);

export type AllSupportedBlockchains = z.infer<typeof supportedBlockchainChainSchema>;
export type EvmCompatibleBlockchain = z.infer<typeof evmChainSchema>;
export type NonCompatibleBlockchain = z.infer<typeof nonEvmChainSchema>;
export type ZeroFeeChains = z.infer<typeof zeroFeeChains>;

// Network-only words users type instead of our network names. Token symbols (BNB, SOL, POL, ETH, TRX, MATIC) are
// deliberately absent: "swap 5 sol" names a token, and rewriting it would change what the user asked for.
const NETWORK_ALIASES: ReadonlyArray<readonly [RegExp, AllSupportedBlockchains]> = [
    [/\bbnb\s+smart\s+chain\b/gi, 'Bep20'],
    [/\bbinance\s+smart\s+chain\b/gi, 'Bep20'],
    [/\bbnb\s+chain\b/gi, 'Bep20'],
    [/\bbsc\b/gi, 'Bep20'],
    [/\bbep[\s-]?20\b/gi, 'Bep20'],
    [/\btrc[\s-]?20\b/gi, 'Tron'],
    [/\berc[\s-]?20\b/gi, 'Ethereum'],
    [/\bop\s+mainnet\b/gi, 'Optimism'],
    [/\barbitrum\s+one\b/gi, 'Arbitrum'],
    [/\basset\s+chain\b/gi, 'AssetChain'],
];

// The argument extractor "corrects typos" towards the closest supported name, which turned "bsc" into Base.
// Rewriting aliases before it reads the message removes that guess.
export const canonicalizeNetworkAliases = (text: string): string =>
    NETWORK_ALIASES.reduce((result, [pattern, network]) => result.replace(pattern, network), text);

export const describeSupportedBlockchains = (chains: readonly string[]) =>
    `Supported blockchains: ${chains.join(', ')}. Users also write networks by other names: BSC, BNB Chain, BNB Smart Chain and BEP-20 mean Bep20; TRC-20 means Tron; ERC-20 means Ethereum. Never turn one network into a different network ("bsc" is Bep20, never Base). Only correct obvious misspellings of a supported name, such as "polgon" for Polygon.`;

export const normalizeBlockchainInput = (network: string): AllSupportedBlockchains => {
    const findChain = (candidate: string) =>
        SUPPORTED_BLOCKCHAINS.find(
            (chain) => chain.toLowerCase() === candidate.trim().toLowerCase()
        );
    const normalizedNetwork = findChain(network) ?? findChain(canonicalizeNetworkAliases(network));
    if (normalizedNetwork) {
        return normalizedNetwork;
    }
    throw new Error(`Unsupported blockchain network: ${network}`);
};

export const isEvmCompatibleBlockchain = (
    network: AllSupportedBlockchains
): network is EvmCompatibleBlockchain => {
    return evmChainSchema.safeParse(network).success;
};
export const isNonEvmCompatibleBlockchain = (
    network: AllSupportedBlockchains
): network is NonCompatibleBlockchain => {
    return nonEvmChainSchema.safeParse(network).success;
};
export const isValidBlockchain = (network: string): network is AllSupportedBlockchains => {
    return supportedBlockchainChainSchema.safeParse(normalizeBlockchainInput(network)).success;
};
