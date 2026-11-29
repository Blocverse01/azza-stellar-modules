import { describe, it, expect, jest } from '@jest/globals';
import { Effect, Layer } from 'effect';
import { NuvionPayoutService } from '@/fx/nuvion/NuvionPayoutService';
import { NuvionConfig, INuvionConfig, NuvionError } from '@/fx/nuvion/types';
import { HttpClient, IHttpClient } from '@/fx/shared/http/client';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import { createFiatPayoutTransaction } from '../../../helpers/fiat-payout-factories';
import { createInMemoryFiatPayoutTransactionStorage } from '../../../helpers/fiat-payout-storage-stub';

jest.mock('@/db/drizzle', () => ({ __esModule: true, db: {} }));

const nuvionConfigFixture: INuvionConfig = {
    baseUrl: 'https://nuvion.test',
    apiKey: 'test-api-key',
    entityId: 'entity_1',
    accountId: 'account_1',
    webhookSecret: 'test-webhook-secret',
};

// verifyByTransactionId resolves the Nuvion transfer id from the stored transaction.
const storageLayer = Layer.succeed(
    FiatPayoutTransactionStorageService,
    createInMemoryFiatPayoutTransactionStorage([
        createFiatPayoutTransaction({
            transactionId: 'tx_1',
            metadata: { nuvion: { transferId: 'transfer_1' } } as any,
        }),
    ]).service
);

const createMockHttpClient = (statusCode: number, body: unknown): IHttpClient => ({
    request: jest.fn(() =>
        Effect.succeed({
            statusCode,
            body: {
                json: async () => body,
                arrayBuffer: async () => new ArrayBuffer(0),
                text: async () => JSON.stringify(body),
            },
        })
    ) as unknown as IHttpClient['request'],
});

const runWithHttpClient = <A>(
    httpClient: IHttpClient,
    program: (service: NuvionPayoutService) => Effect.Effect<A, NuvionError>
) => {
    const layer = NuvionPayoutService.Default.pipe(
        Layer.provide(Layer.succeed(HttpClient, httpClient)),
        Layer.provide(Layer.succeed(NuvionConfig, nuvionConfigFixture)),
        Layer.provide(storageLayer)
    );
    return Effect.runPromise(
        Effect.gen(function* () {
            const service = yield* NuvionPayoutService;
            return yield* program(service);
        }).pipe(Effect.provide(layer))
    );
};

const runWithHttpClientExit = <A>(
    httpClient: IHttpClient,
    program: (service: NuvionPayoutService) => Effect.Effect<A, NuvionError>
) => {
    const layer = NuvionPayoutService.Default.pipe(
        Layer.provide(Layer.succeed(HttpClient, httpClient)),
        Layer.provide(Layer.succeed(NuvionConfig, nuvionConfigFixture)),
        Layer.provide(storageLayer)
    );
    return Effect.runPromiseExit(
        Effect.gen(function* () {
            const service = yield* NuvionPayoutService;
            return yield* program(service);
        }).pipe(Effect.provide(layer))
    );
};

const counterpartyRequestFixture = {
    type: 'individual' as const,
    entity_id: 'entity_1',
    nickname: 'Jane Smith - GBP',
    profile: {
        first_name: 'Jane',
        last_name: 'Smith',
        relationship: 'customer',
        email: 'jane@example.com',
        address: {
            line1: '1 Test Way',
            state_or_province: 'London',
            city: 'London',
            postal_code: 'W1T 3JL',
            country: 'GB',
        },
    },
};

describe('NuvionPayoutService', () => {
    describe('idempotency key header', () => {
        it('sends the Idempotency-Key header on createCounterparty', async () => {
            const httpClient = createMockHttpClient(201, { data: { id: 'cp_1' } });
            await runWithHttpClient(httpClient, (service) =>
                service.createCounterparty(counterpartyRequestFixture, 'idem-key-1')
            );

            expect(httpClient.request).toHaveBeenCalledWith(
                expect.stringContaining('/counterparties'),
                expect.objectContaining({
                    headers: expect.objectContaining({ 'Idempotency-Key': 'idem-key-1' }),
                })
            );
        });

        it('sends the Idempotency-Key header on addPaymentDetails', async () => {
            const httpClient = createMockHttpClient(201, { data: { id: 'pd_1' } });
            await runWithHttpClient(httpClient, (service) =>
                service.addPaymentDetails(
                    {
                        payment_method: 'bank-transfer',
                        currency: 'GBP',
                        country: 'GB',
                        account_holder_name: 'Jane Smith',
                        entity_id: 'entity_1',
                        counterparty_id: 'cp_1',
                    },
                    'idem-key-2'
                )
            );

            expect(httpClient.request).toHaveBeenCalledWith(
                expect.stringContaining('/payment-details'),
                expect.objectContaining({
                    headers: expect.objectContaining({ 'Idempotency-Key': 'idem-key-2' }),
                })
            );
        });

        it('sends the Idempotency-Key header on getFxQuote', async () => {
            const httpClient = createMockHttpClient(201, { data: { id: 'fxq_1' } });
            await runWithHttpClient(httpClient, (service) =>
                service.getFxQuote(
                    {
                        from_currency: 'USC',
                        to_currency: 'GBP',
                        amount_from: 1000,
                        account_id: 'account_1',
                        counterparty_id: 'cp_1',
                        payment_detail_id: 'pd_1',
                    },
                    'idem-key-3'
                )
            );

            expect(httpClient.request).toHaveBeenCalledWith(
                expect.stringContaining('/fx/quote'),
                expect.objectContaining({
                    headers: expect.objectContaining({ 'Idempotency-Key': 'idem-key-3' }),
                })
            );
        });

        it('sends the Idempotency-Key header on initiateTransfer', async () => {
            const httpClient = createMockHttpClient(201, { data: { id: 'transfer_1' } });
            await runWithHttpClient(httpClient, (service) =>
                service.initiateTransfer(
                    {
                        account_id: 'account_1',
                        payment_detail_id: 'pd_1',
                        amount: 1000,
                        currency: 'USC',
                        narration: 'test',
                        payment_type: 'bank-transfer',
                        unique_reference: 'tx_1',
                        counterparty_id: 'cp_1',
                        fx_quote_id: 'fxq_1',
                    },
                    'idem-key-4'
                )
            );

            expect(httpClient.request).toHaveBeenCalledWith(
                expect.stringContaining('/transfers'),
                expect.objectContaining({
                    headers: expect.objectContaining({ 'Idempotency-Key': 'idem-key-4' }),
                })
            );
        });
    });

    describe('error-code extraction', () => {
        it('prefers body.code when present', async () => {
            const httpClient = createMockHttpClient(400, {
                message: 'bad request',
                code: 'INVALID_ACCOUNT',
                error_code: 'SHOULD_NOT_WIN',
                error: { code: 'SHOULD_NOT_WIN_EITHER' },
            });
            const exit = await runWithHttpClientExit(httpClient, (service) =>
                service.createCounterparty(counterpartyRequestFixture, 'idem-key')
            );

            expect(exit.toJSON()).toMatchObject({
                _tag: 'Failure',
                cause: { _tag: 'Fail', failure: { _tag: 'NuvionError', code: 'INVALID_ACCOUNT' } },
            });
        });

        it('falls back to body.error_code when body.code is absent', async () => {
            const httpClient = createMockHttpClient(400, {
                message: 'insufficient funds',
                error_code: 'INSUFFICIENT_FUNDS',
                error: { code: 'SHOULD_NOT_WIN' },
            });
            const exit = await runWithHttpClientExit(httpClient, (service) =>
                service.createCounterparty(counterpartyRequestFixture, 'idem-key')
            );

            expect(exit.toJSON()).toMatchObject({
                _tag: 'Failure',
                cause: {
                    _tag: 'Fail',
                    failure: { _tag: 'NuvionError', code: 'INSUFFICIENT_FUNDS' },
                },
            });
        });

        it('falls back to body.error.code when body.code and body.error_code are absent', async () => {
            const httpClient = createMockHttpClient(400, {
                message: 'compliance block',
                error: { code: 'COMPLIANCE_BLOCK' },
            });
            const exit = await runWithHttpClientExit(httpClient, (service) =>
                service.createCounterparty(counterpartyRequestFixture, 'idem-key')
            );

            expect(exit.toJSON()).toMatchObject({
                _tag: 'Failure',
                cause: {
                    _tag: 'Fail',
                    failure: { _tag: 'NuvionError', code: 'COMPLIANCE_BLOCK' },
                },
            });
        });

        it('falls back to the static per-call-site error code when no recognizable code is present in the response body', async () => {
            const httpClient = createMockHttpClient(400, { message: 'something went wrong' });
            const exit = await runWithHttpClientExit(httpClient, (service) =>
                service.createCounterparty(counterpartyRequestFixture, 'idem-key')
            );

            expect(exit.toJSON()).toMatchObject({
                _tag: 'Failure',
                cause: {
                    _tag: 'Fail',
                    failure: { _tag: 'NuvionError', code: 'COUNTERPARTY_REQUEST_FAILED' },
                },
            });
        });
    });

    describe('verifyByTransactionId status mapping', () => {
        const runVerify = (statusCode: number, body: unknown) => {
            const httpClient = createMockHttpClient(statusCode, body);
            return runWithHttpClient(httpClient, (service) =>
                service.verifyByTransactionId('tx_1')
            );
        };

        it.each([
            ['completed', 'complete'],
            ['success', 'complete'],
            ['successful', 'complete'],
            ['failed', 'failed'],
            ['cancelled', 'failed'],
            ['rejected', 'failed'],
            ['pending', 'processing'],
            ['processing', 'processing'],
            ['submitted', 'processing'],
        ] as const)('maps Nuvion transfer status "%s" to "%s"', async (nuvionStatus, expected) => {
            const result = await runVerify(200, {
                data: { id: 'transfer_1', status: nuvionStatus, unique_reference: 'tx_1' },
            });

            expect(result).toMatchObject({
                exists: true,
                providerTransactionId: 'transfer_1',
                status: expected,
            });
        });

        it('maps an unrecognized status to undefined without failing', async () => {
            const result = await runVerify(200, {
                data: { id: 'transfer_1', status: 'some_unknown_status', unique_reference: 'tx_1' },
            });

            expect(result).toMatchObject({ exists: true, status: undefined });
        });

        it('fails the lookup (never reports not-received) when the transfer lookup errors', async () => {
            const exit = await runWithHttpClientExit(
                createMockHttpClient(404, { message: 'not found' }),
                (service) => service.verifyByTransactionId('tx_1')
            );

            expect(exit._tag).toBe('Failure');
        });

        it('reports unknown, not exists: false, when the response has no transfer data', async () => {
            const result = await runVerify(200, {});

            expect(result).toEqual({
                exists: true,
                providerTransactionId: 'transfer_1',
                status: undefined,
                providerMessage: 'Transfer lookup returned no data',
            });
        });
    });
});
