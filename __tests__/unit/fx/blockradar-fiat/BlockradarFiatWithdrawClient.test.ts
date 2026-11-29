const circuitBreaker = {
    isCircuitOpen: jest.fn(),
    recordFailure: jest.fn(),
    recordSuccess: jest.fn(),
};
jest.mock('@/app/Blockradar/BlockradarCircuitBreaker', () => circuitBreaker);

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: { EGRESS_PROXY_URL: undefined },
}));

const logSync = jest.fn();
jest.mock('@/resources/logger/logtail', () => ({
    __esModule: true,
    default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
    logSync: (...args: unknown[]) => logSync(...args),
}));

jest.mock('@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients', () => ({
    masterWalletApiConfig: { Base: { masterWalletId: 'wallet-base' } },
}));

jest.mock('@/runtime/platform-wallets', () => ({
    peekPlatformAddressId: jest.fn(() => 'hot-evm'),
}));

import { BlockradarFiatWithdrawClient } from '@/fx/blockradar-fiat/BlockradarFiatWithdrawClient';
import {
    BlockradarFiatApiError,
    isCustomerEligibilityError,
    isInsufficientPayoutBalanceError,
    isFiatSessionError,
    isPayoutPartnerUnavailable,
    isRouteUnsupportedError,
} from '@/fx/blockradar-fiat/errors';

const ORIGIN = 'https://api.blockradar.co';
const FIAT = `${ORIGIN}/v2/wallets/wallet-base/withdraw/fiat`;

const jsonResponse = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });

const bankDetails = {
    AccountHolderName: {
        AccountHolderType: 'Individual',
        Name: { FirstName: 'Ada', LastName: 'Obi' },
    },
    BankDetails: { AccountNumber: '000123456789', BankCode: '021000021', AccountType: 'Checking' },
    AccountHolderAddress: {
        Address: '1 Test St',
        City: 'Testville',
        Country: 'US',
        State: 'US-NY',
    },
    PaymentPurpose: 'Personal remittance',
};

const executeParams = {
    sessionId: 'session-1',
    paymentMethod: 'method-ach',
    paymentMethodData: bankDetails,
    reference: 'azza-payout-1',
};

// Shape observed on the live transactions API: bank details sit in `beneficiary` and `recipientAddress`.
const transactionBody = (overrides: Record<string, unknown> = {}) => ({
    status: true,
    message: 'Successful',
    data: {
        id: 'tx-1',
        reference: 'azza-payout-1',
        status: 'PENDING',
        processingStatus: 'PENDING',
        type: 'OFFRAMP',
        amount: '100.00',
        currency: 'USD',
        recipientAddress: '000123456789',
        beneficiary: { name: 'Ada Obi', institutionAccountIdentifier: '000123456789' },
        ...overrides,
    },
});

describe('BlockradarFiatWithdrawClient', () => {
    let fetchMock: jest.Mock;
    let client: BlockradarFiatWithdrawClient;

    beforeEach(() => {
        jest.clearAllMocks();
        circuitBreaker.isCircuitOpen.mockResolvedValue(false);
        fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        client = new BlockradarFiatWithdrawClient({
            apiOrigin: `${ORIGIN}/`,
            walletId: 'wallet-base',
            apiKey: 'test_key',
            retryBaseDelayMs: 0,
        });
    });

    it('requests a rate for the customer on the float wallet', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(200, {
                status: true,
                data: { rate: '0.9958', amount: '100', provider: 'noah', sessionId: 's-1' },
            })
        );

        const rate = await client.getRate({
            assetId: 'asset-usdc',
            currency: 'USD',
            amount: '100',
            amountSide: 'target',
            customerId: 'cust-1',
        });

        const [url, init] = fetchMock.mock.calls[0];
        const parsed = new URL(url);
        expect(`${parsed.origin}${parsed.pathname}`).toBe(`${FIAT}/rates`);
        expect(Object.fromEntries(parsed.searchParams)).toEqual({
            assetId: 'asset-usdc',
            currency: 'USD',
            amount: '100',
            amountSide: 'target',
            customerId: 'cust-1',
        });
        expect(init.headers['x-api-key']).toBe('test_key');
        expect(rate).toEqual({ rate: '0.9958', amount: '100', provider: 'noah', sessionId: 's-1' });
    });

    it('loads payment-method requirements for the session method', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(200, {
                status: true,
                data: {
                    paymentMethodId: 'method-ach',
                    schema: { type: 'object' },
                    sessionId: 's-1',
                },
            })
        );

        const requirements = await client.getPaymentMethodRequirements({
            sessionId: 's-1',
            paymentMethod: 'method-ach',
        });

        const [url] = fetchMock.mock.calls[0];
        const parsed = new URL(url);
        expect(`${parsed.origin}${parsed.pathname}`).toBe(`${FIAT}/payment-method-requirements`);
        expect(Object.fromEntries(parsed.searchParams)).toEqual({
            sessionId: 's-1',
            paymentMethod: 'method-ach',
        });
        expect(requirements).toEqual({
            paymentMethodId: 'method-ach',
            schema: { type: 'object' },
            sessionId: 's-1',
        });
    });

    it('looks up and caches asset ids by symbol', async () => {
        fetchMock.mockImplementation(async () =>
            jsonResponse(200, {
                status: true,
                data: [
                    { id: 'asset-usdc', asset: { symbol: 'USDC' } },
                    { id: 'asset-usdt', asset: { symbol: 'USDT' } },
                ],
            })
        );

        await expect(client.getAssetId('usdc')).resolves.toBe('asset-usdc');
        await expect(client.getAssetId('USDT')).resolves.toBe('asset-usdt');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await expect(client.getAssetId('cNGN')).rejects.toMatchObject({ outcome: 'rejected' });
    });

    it('sends isGaslessWithdraw on master-wallet quote and execute', async () => {
        fetchMock
            .mockResolvedValueOnce(
                jsonResponse(200, {
                    data: {
                        debitAmount: '19.25',
                        networkFee: '0.00000055',
                        networkFeeInUSD: '0.002',
                    },
                })
            )
            .mockResolvedValueOnce(jsonResponse(200, transactionBody()));

        const quote = await client.getQuote({
            sessionId: 'session-1',
            paymentMethod: 'method-ach',
            paymentMethodData: bankDetails,
        });
        await client.execute(executeParams);

        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
            isGaslessWithdraw: true,
        });
        expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
            isGaslessWithdraw: true,
        });
        expect(quote).toMatchObject({
            debitAmount: '19.25',
            networkFee: '0.00000055',
            networkFeeInUSD: '0.002',
        });
    });

    it('executes with our reference and keeps no bank details from the response', async () => {
        fetchMock.mockResolvedValue(jsonResponse(200, transactionBody()));

        const transaction = await client.execute(executeParams);

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(`${FIAT}/execute`);
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ ...executeParams, isGaslessWithdraw: true });
        expect(transaction).toEqual({
            id: 'tx-1',
            reference: 'azza-payout-1',
            status: 'PENDING',
            processingStatus: 'PENDING',
            type: 'OFFRAMP',
            amount: '100.00',
            currency: 'USD',
        });
    });

    it.each([
        ['a lost connection', () => Promise.reject(new Error('socket hang up'))],
        ['a server error', () => Promise.resolve(jsonResponse(502, { message: 'Bad gateway' }))],
        ['a timeout status', () => Promise.resolve(jsonResponse(408, { message: 'Timeout' }))],
        [
            'an unreadable success',
            () => Promise.resolve(jsonResponse(200, { data: { odd: true } })),
        ],
    ])(
        'marks an execute that ends in %s as outcome unknown, without retrying',
        async (_label, respond) => {
            fetchMock.mockImplementation(respond);

            const error = await client.execute(executeParams).catch((e: unknown) => e);

            expect(error).toBeInstanceOf(BlockradarFiatApiError);
            expect((error as BlockradarFiatApiError).outcome).toBe('unknown');
            expect(fetchMock).toHaveBeenCalledTimes(1);
        }
    );

    it("keeps Cloudflare's ray id when Blockradar's origin fails", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ title: 'Error 502: Bad gateway', ray_id: 'abc123' }), {
                status: 502,
                headers: { 'Content-Type': 'application/json', 'cf-ray': 'abc123-LHR' },
            })
        );

        const error = (await client
            .resolvePaymentMethod({
                sessionId: 'session-1',
                paymentMethod: 'method-ach',
                paymentMethodData: bankDetails,
            })
            .catch((e) => e)) as BlockradarFiatApiError;

        expect(error).toMatchObject({
            statusCode: 502,
            path: '/withdraw/fiat/payment-method/resolve',
            method: 'POST',
            rayId: 'abc123-LHR',
            message: 'Blockradar responded 502',
        });
        expect(isPayoutPartnerUnavailable(error)).toBe(true);
    });

    it('keeps validation details from a 400 resolve body on the error', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(400, {
                message: 'Validation failed',
                requestId: 'req-400',
                code: 'bad_request',
                details: {
                    code: 'bad_request',
                    errors: [
                        { field: 'AccountNumber', message: 'invalid' },
                        { field: 'BankCode', value: '021000021' },
                    ],
                },
            })
        );

        const error = (await client
            .resolvePaymentMethod({
                sessionId: 'session-1',
                paymentMethod: 'method-ach',
                paymentMethodData: bankDetails,
            })
            .catch((e) => e)) as BlockradarFiatApiError;

        expect(error).toMatchObject({
            statusCode: 400,
            path: '/withdraw/fiat/payment-method/resolve',
            method: 'POST',
            code: 'bad_request',
            requestId: 'req-400',
            message: 'Validation failed',
            details: {
                code: 'bad_request',
                errors: [
                    { field: 'AccountNumber', message: 'invalid' },
                    { field: 'BankCode', value: '021000021' },
                ],
            },
        });
        expect(isPayoutPartnerUnavailable(error)).toBe(false);
    });

    it('marks a 4xx execute as rejected and keeps the code', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(409, {
                message: 'Customer onboarding pending',
                requestId: 'req-1',
                details: { code: 'CUSTOMER_ONBOARDING_PENDING' },
            })
        );

        const error = (await client
            .execute(executeParams)
            .catch((e) => e)) as BlockradarFiatApiError;

        expect(error).toMatchObject({
            outcome: 'rejected',
            statusCode: 409,
            code: 'CUSTOMER_ONBOARDING_PENDING',
            requestId: 'req-1',
            path: '/withdraw/fiat/execute',
            method: 'POST',
        });
        expect(isCustomerEligibilityError(error)).toBe(true);
        expect(isPayoutPartnerUnavailable(error)).toBe(false);
    });

    it('does not retry a rate-limited execute', async () => {
        fetchMock.mockResolvedValue(jsonResponse(429, { message: 'Too many requests' }));

        await expect(client.execute(executeParams)).rejects.toMatchObject({ outcome: 'rejected' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(circuitBreaker.recordFailure).toHaveBeenCalled();
    });

    it('retries a rate-limited GET', async () => {
        fetchMock
            .mockResolvedValueOnce(jsonResponse(429, { message: 'slow down' }))
            .mockResolvedValueOnce(jsonResponse(200, transactionBody({ status: 'SUCCESS' })));

        await expect(client.getTransaction('tx-1')).resolves.toMatchObject({ status: 'SUCCESS' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('retries a GET once on 502 and then succeeds', async () => {
        fetchMock
            .mockResolvedValueOnce(jsonResponse(502, { message: 'Bad gateway' }))
            .mockResolvedValueOnce(jsonResponse(200, transactionBody({ status: 'SUCCESS' })));

        await expect(client.getTransaction('tx-1')).resolves.toMatchObject({ status: 'SUCCESS' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('retries a GET once on 502, then surfaces the error', async () => {
        fetchMock.mockResolvedValue(jsonResponse(502, { message: 'Bad gateway' }));

        const error = (await client
            .getTransaction('tx-1')
            .catch((e) => e)) as BlockradarFiatApiError;
        expect(error).toMatchObject({
            statusCode: 502,
            method: 'GET',
            path: '/transactions/tx-1',
        });
        expect(isPayoutPartnerUnavailable(error)).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not retry a GET on 500', async () => {
        fetchMock.mockResolvedValue(jsonResponse(500, { message: 'boom' }));

        await expect(client.getTransaction('tx-1')).rejects.toMatchObject({ statusCode: 500 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('retries a GET once on a network error, then marks it not sent', async () => {
        fetchMock.mockRejectedValue(new Error('ECONNRESET'));

        await expect(client.getTransaction('tx-1')).rejects.toMatchObject({
            outcome: 'not_sent',
            statusCode: 0,
            method: 'GET',
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['502', () => Promise.resolve(jsonResponse(502, { message: 'Bad gateway' })), 'unknown'],
        ['a lost connection', () => Promise.reject(new Error('socket hang up')), 'unknown'],
    ])('does not retry a quote POST that ends in %s', async (_label, respond, outcome) => {
        fetchMock.mockImplementation(respond);

        const error = (await client
            .getQuote({
                sessionId: 'session-1',
                paymentMethod: 'method-ach',
                paymentMethodData: bankDetails,
            })
            .catch((e) => e)) as BlockradarFiatApiError;

        expect(error).toMatchObject({
            method: 'POST',
            path: '/withdraw/fiat/quote',
            outcome,
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('strips customerId from a failed rate GET before the error is thrown', async () => {
        fetchMock.mockResolvedValue(jsonResponse(502, { message: 'Bad gateway' }));

        const error = (await client
            .getRate({
                assetId: 'asset-usdc',
                currency: 'USD',
                amount: '8.00',
                amountSide: 'source',
                customerId: 'cust-secret-99',
            })
            .catch((e) => e)) as BlockradarFiatApiError;

        const serialized = JSON.stringify({
            ...error,
            message: error.message,
            path: error.path,
            method: error.method,
        });

        expect(error).toMatchObject({
            method: 'GET',
            path: '/withdraw/fiat/rates',
            statusCode: 502,
        });
        expect(error.path).not.toContain('?');
        expect(serialized).not.toContain('cust-secret-99');
        expect(serialized).not.toContain('8.00');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('customerId')).toBe(
            'cust-secret-99'
        );
    });

    it('sends nothing while the circuit breaker is open', async () => {
        circuitBreaker.isCircuitOpen.mockResolvedValue(true);

        await expect(client.execute(executeParams)).rejects.toMatchObject({ outcome: 'not_sent' });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never puts request bank details in an error', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(400, { message: 'Invalid routing number', echo: bankDetails })
        );

        const error = (await client
            .execute(executeParams)
            .catch((e) => e)) as BlockradarFiatApiError;
        const serialized = JSON.stringify({ ...error, message: error.message });

        expect(serialized).not.toContain('000123456789');
        expect(serialized).not.toContain('021000021');
        expect(serialized).not.toContain('Test St');
    });

    it('finds a payout by its reference', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(200, {
                data: [{ id: 'tx-1', reference: 'azza-payout-1', status: 'PENDING' }],
            })
        );

        await expect(client.findTransactionByReference('azza-payout-1')).resolves.toMatchObject({
            id: 'tx-1',
        });
        expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('reference')).toBe(
            'azza-payout-1'
        );

        fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
        await expect(client.findTransactionByReference('azza-payout-1')).resolves.toBeNull();
    });

    it('flags several payouts sharing one reference for manual review', async () => {
        fetchMock.mockResolvedValue(
            jsonResponse(200, {
                data: [
                    { id: 'tx-1', reference: 'azza-payout-1', status: 'SUCCESS' },
                    { id: 'tx-2', reference: 'azza-payout-1', status: 'SUCCESS' },
                ],
            })
        );

        await expect(client.findTransactionByReference('azza-payout-1')).resolves.toMatchObject({
            id: 'tx-1',
        });
        expect(logSync).toHaveBeenCalledWith(
            'error',
            expect.stringContaining('[PAYOUT_MANUAL_REVIEW]'),
            expect.objectContaining({ transactionIds: ['tx-1', 'tx-2'] })
        );
    });

    it.each([
        [
            'a row with another reference',
            { id: 'tx-other', reference: 'azza-payout-10', status: 'SUCCESS' },
        ],
        ['a row without a reference', { id: 'tx-other', reference: null, status: 'SUCCESS' }],
    ])('fails closed when the filter returns %s', async (_label, row) => {
        fetchMock.mockResolvedValue(
            jsonResponse(200, {
                data: [row, { id: 'tx-1', reference: 'azza-payout-1', status: 'PENDING' }],
            })
        );

        await expect(client.findTransactionByReference('azza-payout-1')).rejects.toThrow(
            'Blockradar ignored the reference filter'
        );
    });

    it('reads payment methods even when the body contains raw control characters', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                '{"status":true,"data":{"paymentMethods":[{"id":"m-1","paymentMethodType":"BankAch","fee":"3","description":"line one\nline two"}]}}',
                { status: 200 }
            )
        );

        await expect(client.getPaymentMethods('s-1')).resolves.toEqual({
            paymentMethods: [{ id: 'm-1', paymentMethodType: 'BankAch', fee: '3' }],
        });
    });

    it('classifies session and route errors', () => {
        const error = (code: string, message = 'x') =>
            new BlockradarFiatApiError({
                message,
                statusCode: 400,
                path: '/',
                outcome: 'rejected',
                code,
            });

        expect(isFiatSessionError(error('FIAT_WITHDRAWAL_SESSION_EXPIRED'))).toBe(true);
        expect(isRouteUnsupportedError(error('OFFRAMP_ROUTE_UNSUPPORTED'))).toBe(true);
        expect(
            isRouteUnsupportedError(
                error('', 'Transfer from USDC to USD not supported at the moment')
            )
        ).toBe(true);
        expect(isFiatSessionError(error('OTHER'))).toBe(false);
        expect(isInsufficientPayoutBalanceError(error('insufficient_balance'))).toBe(true);
        expect(isInsufficientPayoutBalanceError(error('INSUFFICIENT_BALANCE'))).toBe(true);
        expect(
            isInsufficientPayoutBalanceError(error('', 'Insufficient token balance for withdrawal'))
        ).toBe(true);
        expect(isInsufficientPayoutBalanceError(error('OTHER'))).toBe(false);
    });

    describe('with a source address', () => {
        const ADDRESS_FIAT = `${ORIGIN}/v2/wallets/wallet-base/addresses/hot-evm/withdraw/fiat`;
        const payment = {
            sessionId: 'session-1',
            paymentMethod: 'method-ach',
            paymentMethodData: bankDetails,
        };

        beforeEach(() => {
            client = new BlockradarFiatWithdrawClient({
                apiOrigin: ORIGIN,
                walletId: 'wallet-base',
                sourceAddressId: 'hot-evm',
                apiKey: 'test_key',
                retryBaseDelayMs: 0,
            });
        });

        it('quotes and executes against the address', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse(200, { data: { debitAmount: '19.25' } }))
                .mockResolvedValueOnce(jsonResponse(200, transactionBody()));

            await client.getQuote(payment);
            await client.execute(executeParams);

            expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
                `${ADDRESS_FIAT}/quote`,
                `${ADDRESS_FIAT}/execute`,
            ]);
            expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
                ...payment,
                isGaslessWithdraw: true,
            });
            expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
                ...executeParams,
                isGaslessWithdraw: true,
            });
        });

        it('keeps discovery, resolve and the first transaction lookup on the wallet', async () => {
            fetchMock
                .mockResolvedValueOnce(
                    jsonResponse(200, {
                        data: { rate: '0.99', amount: '20', provider: 'noah', sessionId: 's-1' },
                    })
                )
                .mockResolvedValueOnce(jsonResponse(200, { data: { paymentMethods: [] } }))
                .mockResolvedValueOnce(jsonResponse(200, { data: { status: 'resolved' } }))
                .mockResolvedValueOnce(
                    jsonResponse(200, {
                        data: [{ id: 'tx-1', reference: 'azza-payout-1', status: 'PENDING' }],
                    })
                );

            await client.getRate({
                assetId: 'asset-usdc',
                currency: 'USD',
                amount: '20',
                amountSide: 'source',
                customerId: 'cust-1',
            });
            await client.getPaymentMethods('s-1');
            await client.resolvePaymentMethod(payment);
            await client.findTransactionByReference('azza-payout-1');

            const paths = fetchMock.mock.calls.map(([url]) => new URL(url).pathname);
            expect(paths).toEqual([
                '/v2/wallets/wallet-base/withdraw/fiat/rates',
                '/v2/wallets/wallet-base/withdraw/fiat/payment-methods',
                '/v2/wallets/wallet-base/withdraw/fiat/payment-method/resolve',
                '/v1/wallets/wallet-base/transactions',
            ]);
        });

        it('looks for a payout on the address when the wallet has none with that reference', async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: [] })).mockResolvedValueOnce(
                jsonResponse(200, {
                    data: [{ id: 'tx-1', reference: 'azza-payout-1', status: 'PENDING' }],
                })
            );

            await expect(client.findTransactionByReference('azza-payout-1')).resolves.toMatchObject(
                {
                    id: 'tx-1',
                }
            );
            expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
                '/v1/wallets/wallet-base/transactions',
                '/v1/wallets/wallet-base/addresses/hot-evm/transactions',
            ]);
        });

        it('reports not found only when neither the wallet nor the address has the payout', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse(200, { data: [] }))
                .mockResolvedValueOnce(jsonResponse(200, { data: [] }));

            await expect(client.findTransactionByReference('azza-payout-1')).resolves.toBeNull();
        });

        it('refuses an address page that ignores the reference filter', async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: [] })).mockResolvedValueOnce(
                jsonResponse(200, {
                    data: [{ id: 'tx-9', reference: 'other', status: 'SUCCESS' }],
                })
            );

            await expect(client.findTransactionByReference('azza-payout-1')).rejects.toThrow(
                'Blockradar ignored the reference filter'
            );
        });

        it('reads a payout from the address when the wallet does not know its id', async () => {
            fetchMock
                .mockResolvedValueOnce(jsonResponse(404, { message: 'Transaction not found' }))
                .mockResolvedValueOnce(jsonResponse(200, transactionBody()));

            await expect(client.getTransaction('tx-1')).resolves.toMatchObject({ id: 'tx-1' });
            expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
                '/v1/wallets/wallet-base/transactions/tx-1',
                '/v1/wallets/wallet-base/addresses/hot-evm/transactions/tx-1',
            ]);
        });

        it('does not retry a transaction read on the address after a non-404 error', async () => {
            fetchMock.mockResolvedValueOnce(jsonResponse(500, { message: 'boom' }));

            await expect(client.getTransaction('tx-1')).rejects.toMatchObject({ statusCode: 500 });
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('reports address errors with the same path as wallet errors', async () => {
            fetchMock.mockResolvedValue(
                jsonResponse(400, {
                    message: 'Insufficient token balance for withdrawal',
                    code: 'insufficient_balance',
                })
            );

            await expect(client.getQuote(payment)).rejects.toMatchObject({
                path: '/withdraw/fiat/quote',
                code: 'insufficient_balance',
            });
        });
    });
});
