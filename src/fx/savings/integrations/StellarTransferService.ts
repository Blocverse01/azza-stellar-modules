import {
    Asset,
    BASE_FEE,
    Operation,
    TransactionBuilder,
    rpc,
    type Account,
} from '@stellar/stellar-sdk';
import Decimal from 'decimal.js';
import env from '@/constants/env';
import { networkPassphrase } from '@/fx/savings/integrations/BlendV2Service';
import { SavingsUnavailableError } from '@/fx/savings/shared/errors';
import type { AssembledBlendTransaction } from '@/fx/savings/shared/types';
import { TokenAddresses } from '@/resources/web3/core/tokens';

const stellarUsdc = () => {
    const compound =
        env.WEB3_ENVIRONMENT === 'mainnet'
            ? TokenAddresses.USDC_STELLAR_MAINNET
            : TokenAddresses.USDC_STELLAR_TESTNET;
    const [code, issuer] = compound.split(':');
    return new Asset(code, issuer);
};

export const buildStellarUsdcTransfer = async (
    input: {
        sourceAddress: string;
        destinationAddress: string;
        amountUsdc: string;
    },
    loadAccount?: (address: string) => Promise<Account>
): Promise<AssembledBlendTransaction> => {
    if (!loadAccount && !env.SOROBAN_RPC_URL) {
        throw new SavingsUnavailableError({ message: 'Soroban RPC is not configured' });
    }
    const amount = new Decimal(input.amountUsdc);
    if (amount.lte(0) || amount.decimalPlaces() > 7) {
        throw new RangeError('Stellar USDC transfer must be positive with at most seven decimals');
    }
    const account = loadAccount
        ? await loadAccount(input.sourceAddress)
        : await new rpc.Server(env.SOROBAN_RPC_URL).getAccount(input.sourceAddress);
    const transaction = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: networkPassphrase(),
    })
        .addOperation(
            Operation.payment({
                destination: input.destinationAddress,
                asset: stellarUsdc(),
                amount: amount.toFixed(7),
            })
        )
        .setTimeout(30)
        .build();
    return {
        transactionXdr: transaction.toXDR(),
        sourceAddress: input.sourceAddress,
        networkFeeXlm: new Decimal(transaction.fee).div(10_000_000).toFixed(7),
    };
};
