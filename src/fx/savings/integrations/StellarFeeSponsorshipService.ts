import { BASE_FEE, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import Decimal from 'decimal.js';
import { networkPassphrase } from '@/fx/savings/integrations/BlendV2Service';

export const buildSponsoredEnvelope = (input: {
    signedInnerTransactionXdr: string;
    feePayerAddress: string;
}) => {
    const inner = TransactionBuilder.fromXDR(input.signedInnerTransactionXdr, networkPassphrase());
    if (!(inner instanceof Transaction)) {
        throw new TypeError('Expected a regular signed inner Stellar transaction');
    }
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
        input.feePayerAddress,
        BASE_FEE,
        inner,
        networkPassphrase()
    );
    return {
        transactionXdr: feeBump.toXDR(),
        networkFeeXlm: new Decimal(feeBump.fee).div(10_000_000).toFixed(7),
    } as const;
};
