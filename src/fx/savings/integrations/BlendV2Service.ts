import { Context, Effect, Layer } from 'effect';
import type { Account, Transaction } from '@stellar/stellar-sdk';
import { Asset, BASE_FEE, Networks, TransactionBuilder, rpc, xdr } from '@stellar/stellar-sdk';
import { PoolContractV2, RequestType } from '@blend-capital/blend-sdk';
import Decimal from 'decimal.js';
import env from '@/constants/env';
import {
    BlendPoolNotConfiguredError,
    BlendTransactionBuildError,
    BlendWithdrawalLiquidityError,
    SorobanRpcNotConfiguredError,
} from '@/fx/savings/shared/errors';
import type {
    AssembledBlendTransaction,
    BlendSupplyRequestInput,
    BlendWithdrawRequestInput,
} from '@/fx/savings/shared/types';
import { TokenAddresses } from '@/resources/web3/core/tokens';

const USDC_STELLAR_DECIMALS = 7;
export const MAX_I128 = (1n << 127n) - 1n;

export const networkPassphrase = (): string =>
    env.WEB3_ENVIRONMENT === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

export const usdcContractId = (): string => {
    const compound =
        env.WEB3_ENVIRONMENT === 'mainnet'
            ? TokenAddresses.USDC_STELLAR_MAINNET
            : TokenAddresses.USDC_STELLAR_TESTNET;
    const [code, issuer] = compound.split(':');
    return new Asset(code, issuer).contractId(networkPassphrase());
};

export const usdcToStroops = (amountUsdc: string): bigint => {
    const amount = new Decimal(amountUsdc);
    if (amount.lte(0) || amount.decimalPlaces() > USDC_STELLAR_DECIMALS) {
        throw new RangeError('USDC amount must be positive with at most seven decimal places');
    }
    return BigInt(amount.mul(new Decimal(10).pow(USDC_STELLAR_DECIMALS)).toFixed(0));
};

export interface SorobanRpcClientShape {
    readonly getAccount: (address: string) => Promise<Account>;
    readonly simulateTransaction: (tx: Transaction) => Promise<rpc.Api.SimulateTransactionResponse>;
}

export class SorobanRpcClient extends Context.Tag('fx/savings/SorobanRpcClient')<
    SorobanRpcClient,
    SorobanRpcClientShape
>() {}

export const SorobanRpcClientLive = Layer.effect(
    SorobanRpcClient,
    Effect.gen(function* () {
        if (!env.SOROBAN_RPC_URL) {
            return yield* Effect.fail(
                new SorobanRpcNotConfiguredError({
                    message:
                        'SOROBAN_RPC_URL is not configured — cannot reach the Soroban RPC endpoint.',
                })
            );
        }
        const server = new rpc.Server(env.SOROBAN_RPC_URL);
        return {
            getAccount: (address) => server.getAccount(address),
            simulateTransaction: (tx) => server.simulateTransaction(tx),
        } satisfies SorobanRpcClientShape;
    })
);

const isLiquiditySimulationError = (message: string) => {
    const normalized = message.toLowerCase();
    return normalized.includes('liquidity') || normalized.includes('insufficient reserve');
};

export class BlendV2Service extends Effect.Service<BlendV2Service>()('fx/savings/BlendV2Service', {
    effect: Effect.gen(function* () {
        const rpcClient = yield* SorobanRpcClient;

        const buildRequest = (input: {
            stellarAddress: string;
            amount: bigint;
            requestType: 'supply' | 'withdraw';
        }): Effect.Effect<
            AssembledBlendTransaction,
            BlendPoolNotConfiguredError | BlendTransactionBuildError | BlendWithdrawalLiquidityError
        > =>
            Effect.gen(function* () {
                if (!env.BLEND_POOL_ID) {
                    return yield* Effect.fail(
                        new BlendPoolNotConfiguredError({
                            message:
                                'BLEND_POOL_ID is not configured — cannot build a Blend request.',
                        })
                    );
                }

                const submitResultXdr = yield* Effect.try({
                    try: () =>
                        new PoolContractV2(env.BLEND_POOL_ID).submit({
                            from: input.stellarAddress,
                            spender: input.stellarAddress,
                            to: input.stellarAddress,
                            requests: [
                                {
                                    request_type:
                                        input.requestType === 'supply'
                                            ? RequestType.SupplyCollateral
                                            : RequestType.WithdrawCollateral,
                                    address: usdcContractId(),
                                    amount: input.amount,
                                },
                            ],
                        }),
                    catch: (cause) =>
                        new BlendTransactionBuildError({
                            message: 'PoolContractV2.submit() failed',
                            requestType: input.requestType,
                            cause,
                        }),
                });

                const operation = yield* Effect.try({
                    try: () => xdr.Operation.fromXDR(submitResultXdr, 'base64'),
                    catch: (cause) =>
                        new BlendTransactionBuildError({
                            message: 'Failed to decode submit() result into an Operation',
                            requestType: input.requestType,
                            cause,
                        }),
                });

                const account = yield* Effect.tryPromise({
                    try: () => rpcClient.getAccount(input.stellarAddress),
                    catch: (cause) =>
                        new BlendTransactionBuildError({
                            message: 'getAccount() failed',
                            requestType: input.requestType,
                            cause,
                        }),
                });

                const transaction = yield* Effect.try({
                    try: () =>
                        new TransactionBuilder(account, {
                            fee: BASE_FEE,
                            networkPassphrase: networkPassphrase(),
                        })
                            .addOperation(operation)
                            .setTimeout(30)
                            .build(),
                    catch: (cause) =>
                        new BlendTransactionBuildError({
                            message: 'Failed to build the transaction',
                            requestType: input.requestType,
                            cause,
                        }),
                });

                const simulation = yield* Effect.tryPromise({
                    try: () => rpcClient.simulateTransaction(transaction),
                    catch: (cause) =>
                        new BlendTransactionBuildError({
                            message: 'simulateTransaction() failed',
                            requestType: input.requestType,
                            cause,
                        }),
                });

                if (rpc.Api.isSimulationError(simulation)) {
                    const message = `Soroban simulation failed: ${simulation.error}`;
                    if (input.requestType === 'withdraw' && isLiquiditySimulationError(message)) {
                        return yield* Effect.fail(
                            new BlendWithdrawalLiquidityError({ message, cause: simulation })
                        );
                    }
                    return yield* Effect.fail(
                        new BlendTransactionBuildError({
                            message,
                            requestType: input.requestType,
                        })
                    );
                }

                const assembled = yield* Effect.try({
                    try: () => rpc.assembleTransaction(transaction, simulation).build(),
                    catch: (cause) =>
                        new BlendTransactionBuildError({
                            message: 'assembleTransaction() failed',
                            requestType: input.requestType,
                            cause,
                        }),
                });

                return {
                    transactionXdr: assembled.toXDR(),
                    sourceAddress: input.stellarAddress,
                    networkFeeXlm: new Decimal(assembled.fee).div(10_000_000).toFixed(7),
                } satisfies AssembledBlendTransaction;
            });

        const buildSupplyRequest = (input: BlendSupplyRequestInput) =>
            buildRequest({
                stellarAddress: input.stellarAddress,
                amount: usdcToStroops(input.amountUsdc),
                requestType: 'supply',
            });

        const buildWithdrawRequest = (input: BlendWithdrawRequestInput) => {
            if (input.mode === 'partial' && !input.amountUsdc) {
                return Effect.fail(
                    new BlendTransactionBuildError({
                        message: 'Partial withdrawal amount is required',
                        requestType: 'withdraw',
                    })
                );
            }
            return buildRequest({
                stellarAddress: input.stellarAddress,
                amount: input.mode === 'full' ? MAX_I128 : usdcToStroops(input.amountUsdc!),
                requestType: 'withdraw',
            });
        };

        return { buildSupplyRequest, buildWithdrawRequest };
    }),
    dependencies: [],
}) {}
