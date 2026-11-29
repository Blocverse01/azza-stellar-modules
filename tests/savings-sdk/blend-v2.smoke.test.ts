import assert from 'node:assert/strict';
import test from 'node:test';
import {
    Account,
    Asset,
    BASE_FEE,
    Keypair,
    Networks,
    Operation,
    SorobanDataBuilder,
    StrKey,
    Transaction,
    TransactionBuilder,
    rpc,
    xdr,
} from '@stellar/stellar-sdk';
import { PoolContractV2, RequestType } from '@blend-capital/blend-sdk';
import { Effect, Layer } from 'effect';
import env from '../../src/constants/env';
import {
    BlendV2Service,
    MAX_I128,
    SorobanRpcClient,
    networkPassphrase,
    usdcContractId,
    usdcToStroops,
} from '../../src/fx/savings/integrations/BlendV2Service';
import { TokenAddresses } from '../../src/resources/web3/core/tokens';
import { buildSponsoredEnvelope } from '../../src/fx/savings/integrations/StellarFeeSponsorshipService';
import { buildStellarUsdcTransfer } from '../../src/fx/savings/integrations/StellarTransferService';

test('Blend network helpers select public-network USDC for mainnet', () => {
    const originalEnvironment = env.WEB3_ENVIRONMENT;
    env.WEB3_ENVIRONMENT = 'mainnet';
    try {
        const [, issuer] = TokenAddresses.USDC_STELLAR_MAINNET.split(':');
        assert.equal(networkPassphrase(), Networks.PUBLIC);
        assert.equal(usdcContractId(), new Asset('USDC', issuer).contractId(Networks.PUBLIC));
    } finally {
        env.WEB3_ENVIRONMENT = originalEnvironment;
    }
});

test('fee sponsorship wraps a user-signed transaction with an Azza fee payer', () => {
    const user = Keypair.random();
    const feePayer = Keypair.random();
    const inner = new TransactionBuilder(new Account(user.publicKey(), '10'), {
        fee: BASE_FEE,
        networkPassphrase: Networks.TESTNET,
    })
        .addOperation(Operation.manageData({ name: 'savings-fee-test', value: '1' }))
        .setTimeout(30)
        .build();
    inner.sign(user);
    const sponsored = buildSponsoredEnvelope({
        signedInnerTransactionXdr: inner.toXDR(),
        feePayerAddress: feePayer.publicKey(),
    });
    const envelope = xdr.TransactionEnvelope.fromXDR(sponsored.transactionXdr, 'base64');
    assert.equal(envelope.switch(), xdr.EnvelopeType.envelopeTypeTxFeeBump());
    assert.equal(sponsored.networkFeeXlm, '0.0000200');
});

test('cross-chain withdrawal sweep builds an exact Stellar USDC payment', async () => {
    const user = Keypair.random();
    const treasury = Keypair.random();
    const transfer = await buildStellarUsdcTransfer(
        {
            sourceAddress: user.publicKey(),
            destinationAddress: treasury.publicKey(),
            amountUsdc: '12.3456789',
        },
        async (address) => new Account(address, '12')
    );
    const transaction = TransactionBuilder.fromXDR(transfer.transactionXdr, networkPassphrase());
    assert.ok(transaction instanceof Transaction);
    assert.equal(transfer.sourceAddress, user.publicKey());
    assert.equal(transfer.networkFeeXlm, '0.0000100');
    assert.equal(transaction.operations[0]?.type, 'payment');
    if (transaction.operations[0]?.type === 'payment') {
        assert.equal(transaction.operations[0].destination, treasury.publicKey());
        assert.equal(transaction.operations[0].amount, '12.3456789');
        assert.equal(transaction.operations[0].asset.code, 'USDC');
    }
});

test('USDC conversion is exact at seven decimals', () => {
    assert.equal(usdcToStroops('0.0000001'), 1n);
    assert.equal(usdcToStroops('1.2345678'), 12_345_678n);
    assert.equal(usdcToStroops('999999999.9999999'), 9_999_999_999_999_999n);
    assert.throws(() => usdcToStroops('0.00000001'), RangeError);
    assert.throws(() => usdcToStroops('0'), RangeError);
});

test('real Blend v3 package builds a SupplyCollateral operation with user routing', () => {
    const poolId = StrKey.encodeContract(Buffer.alloc(32, 7));
    const assetId = StrKey.encodeContract(Buffer.alloc(32, 8));
    const user = Keypair.random().publicKey();
    const operationXdr = new PoolContractV2(poolId).submit({
        from: user,
        spender: user,
        to: user,
        requests: [
            { request_type: RequestType.SupplyCollateral, address: assetId, amount: 500_000_000n },
        ],
    });
    assert.doesNotThrow(() => xdr.Operation.fromXDR(operationXdr, 'base64'));
});

test('real Blend v3 package builds WithdrawCollateral and exposes the full-withdraw clamp', () => {
    const poolId = StrKey.encodeContract(Buffer.alloc(32, 10));
    const assetId = StrKey.encodeContract(Buffer.alloc(32, 11));
    const user = Keypair.random().publicKey();
    const operationXdr = new PoolContractV2(poolId).submit({
        from: user,
        spender: user,
        to: user,
        requests: [
            {
                request_type: RequestType.WithdrawCollateral,
                address: assetId,
                amount: MAX_I128,
            },
        ],
    });
    assert.equal(MAX_I128, 170141183460469231731687303715884105727n);
    assert.doesNotThrow(() => xdr.Operation.fromXDR(operationXdr, 'base64'));
});

test('BlendV2Service builds, simulates, and assembles supply with an injected RPC', async () => {
    const originalPoolId = env.BLEND_POOL_ID;
    env.BLEND_POOL_ID = StrKey.encodeContract(Buffer.alloc(32, 9));
    const user = Keypair.random().publicKey();
    const rpcLayer = Layer.succeed(SorobanRpcClient, {
        getAccount: async (address: string) => new Account(address, '100'),
        simulateTransaction: async () =>
            ({
                _parsed: true,
                id: 'sim-id',
                latestLedger: 1000,
                events: [],
                transactionData: new SorobanDataBuilder(),
                minResourceFee: '100',
                result: { auth: [], retval: xdr.ScVal.scvVoid() },
            }) as unknown as rpc.Api.SimulateTransactionSuccessResponse,
    });
    try {
        const result = await Effect.runPromise(
            Effect.flatMap(BlendV2Service, (service) =>
                service.buildSupplyRequest({ stellarAddress: user, amountUsdc: '25.0000000' })
            ).pipe(Effect.provide(BlendV2Service.Default.pipe(Layer.provide(rpcLayer))))
        );
        assert.equal(result.sourceAddress, user);
        assert.ok(result.transactionXdr.length > 0);
        assert.equal(result.networkFeeXlm, '0.0000100');
    } finally {
        env.BLEND_POOL_ID = originalPoolId;
    }
});

test('BlendV2Service builds and assembles a partial withdrawal with an injected RPC', async () => {
    const originalPoolId = env.BLEND_POOL_ID;
    env.BLEND_POOL_ID = StrKey.encodeContract(Buffer.alloc(32, 12));
    const user = Keypair.random().publicKey();
    const rpcLayer = Layer.succeed(SorobanRpcClient, {
        getAccount: async (address: string) => new Account(address, '101'),
        simulateTransaction: async () =>
            ({
                _parsed: true,
                id: 'withdraw-sim-id',
                latestLedger: 1001,
                events: [],
                transactionData: new SorobanDataBuilder(),
                minResourceFee: '100',
                result: { auth: [], retval: xdr.ScVal.scvVoid() },
            }) as unknown as rpc.Api.SimulateTransactionSuccessResponse,
    });
    try {
        const result = await Effect.runPromise(
            Effect.flatMap(BlendV2Service, (service) =>
                service.buildWithdrawRequest({
                    stellarAddress: user,
                    mode: 'partial',
                    amountUsdc: '5.0000000',
                })
            ).pipe(Effect.provide(BlendV2Service.Default.pipe(Layer.provide(rpcLayer))))
        );
        assert.equal(result.sourceAddress, user);
        assert.ok(result.transactionXdr.length > 0);
    } finally {
        env.BLEND_POOL_ID = originalPoolId;
    }
});
