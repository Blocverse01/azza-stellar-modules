/** Wraps the two Blockradar managed-address signing methods. Stale sequences
 * require a freshly built envelope; ambiguous HTTP outcomes require provider
 * reconciliation. Neither case may blindly resubmit the original request. */

import { Context, Effect, Layer } from 'effect';
import {
    SigningFailedError,
    SigningSubmissionUncertainError,
    StaleSequenceError,
} from '@/fx/savings/shared/errors';
import type {
    BlockradarSigningResponse,
    StellarMasterSigningInput,
    StellarSigningInput,
    StellarSigningResult,
} from '@/fx/savings/shared/types';

const STALE_SEQUENCE_PATTERN = /tx_bad_seq|bad[_-]?seq/i;
export interface StellarSigningClientShape {
    readonly signAndBroadcast: (
        addressId: string,
        transactionXdr: string,
        reference: string,
        metadata?: Record<string, unknown>
    ) => Promise<BlockradarSigningResponse>;
    readonly signOnly: (
        addressId: string,
        transactionXdr: string,
        reference: string,
        metadata?: Record<string, unknown>
    ) => Promise<BlockradarSigningResponse>;
    readonly signMasterAndBroadcast: (
        transactionXdr: string,
        reference: string,
        metadata?: Record<string, unknown>
    ) => Promise<BlockradarSigningResponse>;
}

export class StellarSigningClient extends Context.Tag('fx/savings/StellarSigningClient')<
    StellarSigningClient,
    StellarSigningClientShape
>() {}

export const StellarSigningClientLive = Layer.effect(
    StellarSigningClient,
    Effect.gen(function* () {
        const { getMasterWalletClient } = yield* Effect.promise(
            () =>
                import('@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients')
        );
        // getMasterWalletClient('Stellar') already satisfies StellarSigningClientShape —
        // BlockradarMasterWalletApiClient.signAndBroadcast/signOnly (implementation-spec §9.1).
        return getMasterWalletClient('Stellar');
    })
);

const classifySigningFailure = (
    input: StellarSigningInput | StellarMasterSigningInput,
    cause: unknown
): StaleSequenceError | SigningSubmissionUncertainError => {
    const message = cause instanceof Error ? cause.message : String(cause);

    if (STALE_SEQUENCE_PATTERN.test(message)) {
        return new StaleSequenceError({
            reference: input.reference,
            transactionXdr: input.transactionXdr,
            cause,
        });
    }

    return new SigningSubmissionUncertainError({
        reference: input.reference,
        transactionXdr: input.transactionXdr,
        cause,
    });
};

export class StellarSigningService extends Effect.Service<StellarSigningService>()(
    'fx/savings/StellarSigningService',
    {
        effect: Effect.gen(function* () {
            const client = yield* StellarSigningClient;

            const perform = (
                method: 'signAndBroadcast' | 'signOnly',
                input: StellarSigningInput
            ): Effect.Effect<
                StellarSigningResult,
                StaleSequenceError | SigningSubmissionUncertainError | SigningFailedError
            > =>
                Effect.gen(function* () {
                    const result = yield* Effect.tryPromise({
                        // Called as client[method](...), not a detached reference — the real
                        // client implementation is a class method that relies on `this`.
                        try: () =>
                            client[method](
                                input.addressId,
                                input.transactionXdr,
                                input.reference,
                                input.metadata ? { ...input.metadata } : undefined
                            ),
                        catch: (cause) => classifySigningFailure(input, cause),
                    });

                    if (result.status === 'FAILED') {
                        return yield* Effect.fail(
                            new SigningFailedError({
                                reference: input.reference,
                                transactionXdr: input.transactionXdr,
                                message: `Blockradar signing reported status FAILED for reference ${input.reference}`,
                                cause: result,
                            })
                        );
                    }

                    return {
                        providerTransactionId: result.id,
                        txHash: result.hash ?? null,
                        status: result.status ?? 'PENDING',
                        signedTransaction: result.signedTransaction ?? null,
                    } satisfies StellarSigningResult;
                });

            const signAndBroadcast = (input: StellarSigningInput) =>
                perform('signAndBroadcast', input);
            const signOnly = (input: StellarSigningInput) => perform('signOnly', input);

            const signMasterAndBroadcast = (
                input: StellarMasterSigningInput
            ): Effect.Effect<
                StellarSigningResult,
                StaleSequenceError | SigningSubmissionUncertainError | SigningFailedError
            > =>
                Effect.gen(function* () {
                    const result = yield* Effect.tryPromise({
                        try: () =>
                            client.signMasterAndBroadcast(
                                input.transactionXdr,
                                input.reference,
                                input.metadata ? { ...input.metadata } : undefined
                            ),
                        catch: (cause) => classifySigningFailure(input, cause),
                    });

                    if (result.status === 'FAILED') {
                        return yield* Effect.fail(
                            new SigningFailedError({
                                reference: input.reference,
                                transactionXdr: input.transactionXdr,
                                message: `Blockradar master-wallet signing reported status FAILED for reference ${input.reference}`,
                                cause: result,
                            })
                        );
                    }

                    return {
                        providerTransactionId: result.id,
                        txHash: result.hash ?? null,
                        status: result.status ?? 'PENDING',
                        signedTransaction: result.signedTransaction ?? null,
                    } satisfies StellarSigningResult;
                });

            return { signAndBroadcast, signOnly, signMasterAndBroadcast };
        }),
        dependencies: [],
    }
) {}
