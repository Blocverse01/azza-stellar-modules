import Decimal from 'decimal.js';
import env from '@/constants/env';
import { SavingsUnavailableError } from '@/fx/savings/shared/errors';
import { TokenAddresses } from '@/resources/web3/core/tokens';

const networkPassphrase = () =>
    env.WEB3_ENVIRONMENT === 'mainnet'
        ? 'Public Global Stellar Network ; September 2015'
        : 'Test SDF Network ; September 2015';
const usdcContractId = async () => {
    const { Asset } = await import('@stellar/stellar-sdk');
    const compound =
        env.WEB3_ENVIRONMENT === 'mainnet'
            ? TokenAddresses.USDC_STELLAR_MAINNET
            : TokenAddresses.USDC_STELLAR_TESTNET;
    const [code, issuer] = compound.split(':');
    return new Asset(code, issuer).contractId(networkPassphrase());
};

export class PoolPositionService {
    private configuration() {
        if (!env.BLEND_POOL_ID || !env.SOROBAN_RPC_URL) {
            throw new SavingsUnavailableError({
                message: 'Blend pool or Soroban RPC is not configured',
            });
        }
        return {
            poolId: env.BLEND_POOL_ID,
            network: { rpc: env.SOROBAN_RPC_URL, passphrase: networkPassphrase() },
        };
    }

    async readPool() {
        const [{ PoolV2 }, usdcId] = await Promise.all([
            import('@blend-capital/blend-sdk'),
            usdcContractId(),
        ]);
        const { poolId, network } = this.configuration();
        const pool = await PoolV2.load(network, poolId);
        const reserve = pool.reserves.get(usdcId);
        if (!reserve)
            throw new SavingsUnavailableError({ message: 'USDC is not in the Blend pool' });
        return {
            pool,
            reserve,
            apy: new Decimal(reserve.estSupplyApy).toString(),
            utilization: new Decimal(reserve.getUtilization().toString())
                .div(10_000_000)
                .toFixed(7),
        };
    }

    async getPosition(stellarAddress: string) {
        const { pool, reserve, apy } = await this.readPool();
        const user = await pool.loadUser(stellarAddress);
        const current = new Decimal(user.getCollateral(reserve).toString())
            .div(10_000_000)
            .toFixed(7);
        return { currentBalanceUsdc: current, apy };
    }
}

export const poolPositionService = new PoolPositionService();
