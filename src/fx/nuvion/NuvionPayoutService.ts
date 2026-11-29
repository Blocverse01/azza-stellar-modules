import { Effect } from 'effect';
import { HttpClient } from '@/fx/shared/http/client';
import { FiatPayoutTransactionStorageService } from '@/fx/fiat-payout/storage/FiatPayoutTransactionStorageService';
import {
    NuvionConfig,
    NuvionError,
    NuvionApiResponse,
    NuvionCounterparty,
    NuvionPaymentDetail,
    NuvionFxQuote,
    NuvionTransfer,
    NuvionTransactionMetadata,
    INuvionPayoutService,
} from './types';

type NuvionErrorResponseBody = NuvionApiResponse & {
    type?: string;
    code?: string;
    error_code?: string;
    error?: { code?: string };
};

export class NuvionPayoutService extends Effect.Service<NuvionPayoutService>()(
    'fx/NuvionPayoutService',
    {
        effect: Effect.gen(function* () {
            const httpClient = yield* HttpClient;
            const config = yield* NuvionConfig;
            const transactionStorage = yield* FiatPayoutTransactionStorageService;

            const buildUrl = (path: string): string => {
                const base = config.baseUrl.replace(/\/+$/, '');
                const cleanPath = path.replace(/^\/+/, '');
                return `${base}/${cleanPath}`;
            };

            const sendRequest = <T>(
                method: 'GET' | 'POST',
                path: string,
                body: unknown,
                idempotencyKey: string | undefined,
                options: { errorCode: string; operation: string }
            ): Effect.Effect<NuvionApiResponse<T>, NuvionError> =>
                Effect.gen(function* () {
                    const url = buildUrl(path);

                    const headers: Record<string, string> = {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${config.apiKey}`,
                    };
                    if (idempotencyKey) {
                        headers['Idempotency-Key'] = idempotencyKey;
                    }

                    const response = yield* httpClient
                        .request(url, {
                            method,
                            headers,
                            body: body ? Buffer.from(JSON.stringify(body)) : Buffer.from(''),
                        })
                        .pipe(
                            Effect.mapError(
                                (error) =>
                                    new NuvionError({
                                        message: `Nuvion ${options.operation} request failed`,
                                        code: options.errorCode,
                                        context: error,
                                    })
                            )
                        );

                    if (response.statusCode < 200 || response.statusCode >= 300) {
                        const responseBody = yield* Effect.tryPromise({
                            try: () => response.body.json(),
                            catch: (error) =>
                                new NuvionError({
                                    message: `Failed to parse Nuvion ${options.operation} error response`,
                                    code: `${options.errorCode}_PARSE_ERROR`,
                                    context: error,
                                }),
                        });

                        const apiResponse = responseBody as NuvionErrorResponseBody;

                        const extractedCode =
                            apiResponse.type ??
                            apiResponse.code ??
                            apiResponse.error_code ??
                            apiResponse.error?.code;

                        let errorCode = options.errorCode;
                        if (typeof extractedCode === 'string' && extractedCode.length > 0) {
                            errorCode = extractedCode;
                        } else {
                            yield* Effect.logWarning(
                                `Nuvion ${options.operation} error response had no recognizable error code — falling back to static code`,
                                {
                                    fallbackCode: options.errorCode,
                                    statusCode: response.statusCode,
                                    body: apiResponse,
                                }
                            );
                        }

                        return yield* Effect.fail(
                            new NuvionError({
                                message:
                                    apiResponse.message ||
                                    `Nuvion ${options.operation} failed with status ${response.statusCode}`,
                                code: errorCode,
                                context: { statusCode: response.statusCode, body: apiResponse },
                            })
                        );
                    }

                    return yield* Effect.tryPromise({
                        try: () => response.body.json() as Promise<NuvionApiResponse<T>>,
                        catch: (error) =>
                            new NuvionError({
                                message: `Failed to parse Nuvion ${options.operation} success response`,
                                code: `${options.errorCode}_PARSE_ERROR`,
                                context: error,
                            }),
                    });
                });

            const post = <T>(
                path: string,
                body: unknown,
                idempotencyKey: string,
                options: { errorCode: string; operation: string }
            ): Effect.Effect<NuvionApiResponse<T>, NuvionError> =>
                sendRequest<T>('POST', path, body, idempotencyKey, options);

            const get = <T>(
                path: string,
                options: { errorCode: string; operation: string }
            ): Effect.Effect<NuvionApiResponse<T>, NuvionError> =>
                sendRequest<T>('GET', path, undefined, undefined, options);

            const createCounterparty: INuvionPayoutService['createCounterparty'] = (
                request,
                idempotencyKey
            ) =>
                post<NuvionCounterparty>('/counterparties', request, idempotencyKey, {
                    errorCode: 'COUNTERPARTY_REQUEST_FAILED',
                    operation: 'createCounterparty',
                });

            const addPaymentDetails: INuvionPayoutService['addPaymentDetails'] = (
                request,
                idempotencyKey
            ) =>
                post<NuvionPaymentDetail>('/payment-details', request, idempotencyKey, {
                    errorCode: 'PAYMENT_DETAIL_REQUEST_FAILED',
                    operation: 'addPaymentDetails',
                });

            const getFxQuote: INuvionPayoutService['getFxQuote'] = (request, idempotencyKey) =>
                post<NuvionFxQuote>('/fx-quotes', request, idempotencyKey, {
                    errorCode: 'FX_QUOTE_REQUEST_FAILED',
                    operation: 'getFxQuote',
                });

            const initiateTransfer: INuvionPayoutService['initiateTransfer'] = (
                request,
                idempotencyKey
            ) =>
                post<NuvionTransfer>('/transfers', request, idempotencyKey, {
                    errorCode: 'TRANSFER_REQUEST_FAILED',
                    operation: 'initiateTransfer',
                });

            const getTransfer: INuvionPayoutService['getTransfer'] = (providerTransferId) =>
                get<NuvionTransfer>(`/transfers/${encodeURIComponent(providerTransferId)}`, {
                    errorCode: 'GET_TRANSFER_REQUEST_FAILED',
                    operation: 'getTransfer',
                });

            const mapNuvionTransferStatus = (
                status: string
            ): 'processing' | 'complete' | 'failed' | undefined => {
                const normalized = status.toLowerCase();

                if (['completed', 'success', 'successful'].includes(normalized)) {
                    return 'complete';
                }
                if (
                    [
                        'failed',
                        'cancelled',
                        'canceled',
                        'rejected',
                        'declined',
                        'reversed',
                    ].includes(normalized)
                ) {
                    return 'failed';
                }
                if (['pending', 'processing', 'submitted', 'initiated'].includes(normalized)) {
                    return 'processing';
                }

                return undefined;
            };

            const verifyByTransactionId: INuvionPayoutService['verifyByTransactionId'] = (
                transactionId
            ) =>
                Effect.gen(function* () {
                    const transaction = yield* transactionStorage
                        .getTransactionById(transactionId)
                        .pipe(Effect.catchAll(() => Effect.succeed(undefined)));

                    const nuvionMeta = transaction?.metadata?.nuvion as
                        | NuvionTransactionMetadata
                        | undefined;
                    const providerTransferId = nuvionMeta?.transferId;

                    if (!providerTransferId) {
                        return yield* Effect.fail(
                            new NuvionError({
                                message: `Cannot verify transaction ${transactionId} — no Nuvion transfer id was ever captured; requires manual review via Nuvion's dashboard`,
                                code: 'NO_PROVIDER_TRANSACTION_ID',
                            })
                        );
                    }

                    const result = yield* getTransfer(providerTransferId);
                    const transfer = result.data;
                    // We hold this transfer id, so "no data" is an anomaly, not proof it was never
                    // received; exists: false would let the retry path re-send the payout.
                    if (!transfer) {
                        return {
                            exists: true,
                            providerTransactionId: providerTransferId,
                            status: undefined,
                            providerMessage: 'Transfer lookup returned no data',
                        };
                    }

                    return {
                        exists: true,
                        providerTransactionId: transfer.id,
                        status: mapNuvionTransferStatus(transfer.status),
                        providerMessage: transfer.status,
                    };
                });

            const service: INuvionPayoutService = {
                createCounterparty,
                addPaymentDetails,
                getFxQuote,
                initiateTransfer,
                getTransfer,
                verifyByTransactionId,
            };

            return service;
        }),
        dependencies: [],
    }
) {}
