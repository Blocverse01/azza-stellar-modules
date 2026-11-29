import { Effect, Exit, Layer } from 'effect';
import {
    StellarSigningClient,
    StellarSigningService,
    type StellarSigningClientShape,
} from '@/fx/savings/integrations/StellarSigningService';
import {
    SigningFailedError,
    SigningSubmissionUncertainError,
    StaleSequenceError,
} from '@/fx/savings/shared/errors';

/**
 * integrations/StellarSigningService.test.ts — R-18/R-25: both named failure modes
 * (stale sequence, broadcast timeout) plus the generic-failure and success branches,
 * all against a mocked StellarSigningClient — no real Blockradar call.
 */

const INPUT = {
    addressId: 'address-1',
    transactionXdr: 'AAAA-fake-xdr-AAAA',
    reference: 'savings-stake-req-1-attempt-1',
};

const runWithClient = (
    client: StellarSigningClientShape,
    method: 'signAndBroadcast' | 'signOnly'
) =>
    Effect.runPromiseExit(
        Effect.gen(function* () {
            const service = yield* StellarSigningService;
            return yield* service[method](INPUT);
        }).pipe(
            Effect.provide(
                StellarSigningService.Default.pipe(
                    Layer.provide(Layer.succeed(StellarSigningClient, client))
                )
            )
        )
    );

describe('integrations/StellarSigningService', () => {
    it('signAndBroadcast success: returns the provider transaction id, hash, and status', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest
                .fn()
                .mockResolvedValue({ id: 'tx-1', hash: 'abc123', status: 'SUCCESS' }),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signAndBroadcast');

        expect(Exit.isSuccess(exit)).toBe(true);
        if (Exit.isSuccess(exit)) {
            expect(exit.value).toEqual({
                providerTransactionId: 'tx-1',
                txHash: 'abc123',
                status: 'SUCCESS',
                signedTransaction: null,
            });
        }
        expect(client.signAndBroadcast).toHaveBeenCalledWith(
            INPUT.addressId,
            INPUT.transactionXdr,
            INPUT.reference,
            undefined
        );
    });

    it('R-18: a thrown tx_bad_seq error surfaces as a typed StaleSequenceError carrying the reference and original XDR', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest.fn().mockRejectedValue(new Error('Blockradar 400: tx_bad_seq')),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signAndBroadcast');

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
            const failure = exit.cause._tag === 'Fail' ? exit.cause.error : undefined;
            expect(failure).toBeInstanceOf(StaleSequenceError);
            expect((failure as StaleSequenceError).reference).toBe(INPUT.reference);
            expect((failure as StaleSequenceError).transactionXdr).toBe(INPUT.transactionXdr);
        }
    });

    it('an ambiguous HTTP timeout surfaces as reconciling, never a blind retry', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest
                .fn()
                .mockRejectedValue(new Error('request timeout waiting for broadcast')),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signAndBroadcast');

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
            const failure = exit.cause._tag === 'Fail' ? exit.cause.error : undefined;
            expect(failure).toBeInstanceOf(SigningSubmissionUncertainError);
        }
    });

    it('accepts PENDING as a normal asynchronous submission', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest
                .fn()
                .mockResolvedValue({ id: 'tx-2', hash: 'pending-hash', status: 'PENDING' }),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signAndBroadcast');

        expect(Exit.isSuccess(exit)).toBe(true);
        if (Exit.isSuccess(exit)) {
            expect(exit.value).toMatchObject({ status: 'PENDING', txHash: 'pending-hash' });
        }
    });

    it('a FAILED result status surfaces as a typed SigningFailedError, not silently treated as success', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest.fn().mockResolvedValue({ id: 'tx-3', status: 'FAILED' }),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signAndBroadcast');

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
            const failure = exit.cause._tag === 'Fail' ? exit.cause.error : undefined;
            expect(failure).toBeInstanceOf(SigningFailedError);
        }
    });

    it('an unclassified transport error is ambiguous and must be reconciled', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest
                .fn()
                .mockRejectedValue(new Error('unexpected 500 from Blockradar')),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signAndBroadcast');

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
            const failure = exit.cause._tag === 'Fail' ? exit.cause.error : undefined;
            expect(failure).toBeInstanceOf(SigningSubmissionUncertainError);
        }
    });

    it('signOnly is wired independently of signAndBroadcast and classifies failures the same way', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest.fn(),
            signOnly: jest.fn().mockRejectedValue(new Error('bad_seq: sequence number too old')),
            signMasterAndBroadcast: jest.fn(),
        };

        const exit = await runWithClient(client, 'signOnly');

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
            const failure = exit.cause._tag === 'Fail' ? exit.cause.error : undefined;
            expect(failure).toBeInstanceOf(StaleSequenceError);
        }
        expect(client.signOnly).toHaveBeenCalledWith(
            INPUT.addressId,
            INPUT.transactionXdr,
            INPUT.reference,
            undefined
        );
        expect(client.signAndBroadcast).not.toHaveBeenCalled();
    });

    it('uses the master-wallet endpoint for the outer fee-bump signature and broadcast', async () => {
        const client: StellarSigningClientShape = {
            signAndBroadcast: jest.fn(),
            signOnly: jest.fn(),
            signMasterAndBroadcast: jest
                .fn()
                .mockResolvedValue({ id: 'master-tx-1', hash: 'hash-1', status: 'PENDING' }),
        };
        const masterInput = {
            transactionXdr: INPUT.transactionXdr,
            reference: INPUT.reference,
        };
        const exit = await Effect.runPromiseExit(
            Effect.gen(function* () {
                const service = yield* StellarSigningService;
                return yield* service.signMasterAndBroadcast(masterInput);
            }).pipe(
                Effect.provide(
                    StellarSigningService.Default.pipe(
                        Layer.provide(Layer.succeed(StellarSigningClient, client))
                    )
                )
            )
        );

        expect(Exit.isSuccess(exit)).toBe(true);
        expect(client.signMasterAndBroadcast).toHaveBeenCalledWith(
            masterInput.transactionXdr,
            masterInput.reference,
            undefined
        );
        expect(client.signAndBroadcast).not.toHaveBeenCalled();
    });
});
