import { Effect } from 'effect';

const buildSupplyMock = jest.fn();
const balancesMock = jest.fn();
const limitMock = jest.fn();
const prepareMock = jest.fn();
const feeQuoteMock = jest.fn();

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        WEB3_ENVIRONMENT: 'testnet',
        BLEND_POOL_ID: 'pool',
        SOROBAN_RPC_URL: 'https://rpc.example.test',
        BLEND_SAVINGS_MAX_DEPOSIT_FEE_XLM: '0.3',
    },
}));
jest.mock('@/app/FeatureFlag/FeatureFlagService', () => ({
    __esModule: true,
    default: { isFeatureEnabled: async () => true },
}));
jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/assets', () => ({
    getBlockradarAssetId: (id: string) => id,
}));
jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients', () => ({
    getMasterWalletClient: () => ({
        getWithdrawNetworkFee: async () => ({ networkFee: '0', networkFeeInUSD: '0' }),
    }),
}));
jest.mock('@/app/WalletManagement/WalletActivationService', () => ({
    normalizeNetworkForDb: (network: string) => network.toUpperCase(),
}));
jest.mock('@/db/drizzle', () => ({
    db: { select: () => ({ from: () => ({ where: () => ({ limit: limitMock }) }) }) },
}));
jest.mock('@/fx/savings/domain/PoolPositionService', () => ({
    poolPositionService: { readPool: async () => ({ apy: '0.05' }) },
}));
jest.mock('@/fx/savings/domain/SavingsLedgerService', () => ({
    savingsLedgerService: { prepare: (...args: unknown[]) => prepareMock(...args) },
}));
jest.mock('@/fx/savings/domain/UtilizationGuardService', () => ({}));
jest.mock('@/fx/savings/queue/integration', () => ({}));
jest.mock('@/runtime/wallet', () => ({
    __esModule: true,
    default: {
        getSupportedNetworks: () => ['Stellar', 'Base'],
        getNetworkBalances: (...args: unknown[]) => balancesMock(...args),
    },
}));
jest.mock('@/runtime/platform-wallets', () => ({
    __esModule: true,
    default: { getUserWallet: async () => ({ address: 'treasury' }) },
    getPlatformAddressId: async () => 'treasury-id',
}));
jest.mock('@/fx/savings/domain/SavingsFeeService', () => ({
    sponsoredFeeForInnerTransaction: jest.requireActual(
        '@/fx/savings/domain/savings-fee-calculations'
    ).sponsoredFeeForInnerTransaction,
    parsePositiveFeeCap: () => '0.3000000',
    requireSavingsFeePayer: async () => ({ walletId: 'payer-id', address: 'payer' }),
    requireFeePayerXlm: async () => {},
    calculateSavingsFeeQuote: (...args: unknown[]) => feeQuoteMock(...args),
}));
jest.mock('@/fx/savings/integrations/BlendV2Service', () => {
    const { Context, Effect, Layer } = jest.requireActual('effect');
    const service = Context.GenericTag('TestBlendService');
    service.Default = Layer.succeed(service, {
        buildSupplyRequest: (...args: unknown[]) => buildSupplyMock(...args),
    });
    return { BlendV2Service: service, SorobanRpcClientLive: Layer.empty };
});

import { prepareDeposit } from '@/fx/savings';

const balance = (network: string, amount: string) => [
    {
        balance: amount,
        asset: { network, tokenName: 'USDC', listItemId: `usdc-${network}` },
    },
];

describe('Savings deposit source selection', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        limitMock.mockResolvedValue([{ address: 'stellar-user', addressId: 'wallet-id' }]);
        limitMock.mockResolvedValueOnce([{ kycStatus: 'VERIFIED' }]);
        buildSupplyMock.mockReturnValue(Effect.succeed({ networkFeeXlm: '0.01' }));
        feeQuoteMock.mockResolvedValue({ estimatedFeeUsdc: '0.1', maxFeeUsdc: '0.11' });
        prepareMock.mockImplementation(async (input) => ({
            operation: { ...input, id: 'operation', confirmationExpiresAt: input.expiresAt },
            existing: false,
        }));
    });

    it('quotes an inventory deposit with an empty Stellar wallet without simulating supply', async () => {
        balancesMock.mockImplementation(async (_user, network) =>
            balance(network, network === 'Base' ? '10' : '0')
        );
        const quote = await prepareDeposit({ userId: 'user', amountUsdc: '2' });
        expect(quote.fundingRoute).toBe('inventory');
        expect(quote.sourceChain).toBe('Base');
        expect(quote.estimatedNetworkFeeXlm).toBe('0.3000000');
        expect(buildSupplyMock).not.toHaveBeenCalled();
    });

    it('simulates supply for a funded Stellar source and quotes its actual fee', async () => {
        balancesMock.mockImplementation(async (_user, network) => balance(network, '10'));
        const quote = await prepareDeposit({ userId: 'user', amountUsdc: '2' });
        expect(quote.fundingRoute).toBe('stellar_direct');
        expect(quote.estimatedNetworkFeeXlm).toBe('0.0100100');
        expect(buildSupplyMock).toHaveBeenCalledWith({
            stellarAddress: 'stellar-user',
            amountUsdc: '2',
        });
    });

    it('rejects insufficient funds before simulating or preparing a deposit', async () => {
        balancesMock.mockImplementation(async (_user, network) => balance(network, '0'));
        await expect(prepareDeposit({ userId: 'user', amountUsdc: '2' })).rejects.toThrow(
            'No supported USDC balance can cover this savings deposit'
        );
        expect(buildSupplyMock).not.toHaveBeenCalled();
        expect(prepareMock).not.toHaveBeenCalled();
    });

    it('still rejects a direct Stellar simulation above the configured fee cap', async () => {
        balancesMock.mockImplementation(async (_user, network) => balance(network, '10'));
        buildSupplyMock.mockReturnValue(Effect.succeed({ networkFeeXlm: '0.4' }));
        await expect(prepareDeposit({ userId: 'user', amountUsdc: '2' })).rejects.toThrow(
            'The Blend deposit fee exceeds the configured safety cap'
        );
        expect(prepareMock).not.toHaveBeenCalled();
    });
});
