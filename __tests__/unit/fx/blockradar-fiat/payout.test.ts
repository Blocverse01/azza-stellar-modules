import { preparePayout } from '@/fx/blockradar-fiat/payout';

const paymentMethod = (type: 'BankAch' | 'BankLocal' | 'BankFedwire') => ({
    id: `method-${type}`,
    paymentMethodType: type,
    supportsPaymentMethodResolution: true,
});

const clientFor = (type: 'BankAch' | 'BankLocal' | 'BankFedwire') => ({
    getAssetId: jest.fn(async () => 'asset-usdc'),
    getRate: jest.fn(async () => ({ rate: '0.99', sessionId: 'session-1' })),
    getPaymentMethods: jest.fn(async () => ({ paymentMethods: [paymentMethod(type)] })),
    getPaymentMethodRequirements: jest.fn(async () => ({ schema: {} })),
    resolvePaymentMethod: jest.fn(async () => ({ status: 'resolved' })),
    getQuote: jest.fn(async () => ({ debitAmount: '100', amountFiat: '100' })),
    execute: jest.fn(),
    getTransaction: jest.fn(),
    findTransactionByReference: jest.fn(),
});

describe('preparePayout', () => {
    it.each([
        ['USD', 'US-NJ', 'NJ'],
        ['USD', 'NJ', 'NJ'],
        ['CAD', 'CA-ON', 'ON'],
    ] as const)(
        'sends %s state %s as %s on resolve and quote',
        async (currency, state, expected) => {
            const paymentMethodType = currency === 'USD' ? 'BankAch' : 'BankLocal';
            const client = clientFor(paymentMethodType);
            const paymentMethodData = {
                AccountHolderAddress: { State: state },
                AccountHolderName: {},
                BankDetails: {},
                PaymentPurpose: 'Personal Remittance',
            };

            const prepared = await preparePayout(client, {
                customerId: 'cust-1',
                currency,
                amount: '100.00',
                amountSide: 'target',
                paymentMethodData,
            });

            expect(prepared.kind).toBe('ready');
            const expectedData = {
                ...paymentMethodData,
                AccountHolderAddress: { State: expected },
            };
            expect(client.resolvePaymentMethod).toHaveBeenCalledWith({
                sessionId: 'session-1',
                paymentMethod: `method-${paymentMethodType}`,
                paymentMethodData: expectedData,
            });
            expect(client.getQuote).toHaveBeenCalledWith(
                expect.objectContaining({ paymentMethodData: expectedData })
            );
            if (prepared.kind === 'ready') {
                expect(prepared.payment.paymentMethodData).toEqual(expectedData);
            }
        }
    );

    it('uses the requested USD payment method instead of hard-coded ACH', async () => {
        const client = clientFor('BankFedwire');

        const prepared = await preparePayout(client, {
            customerId: 'cust-1',
            currency: 'USD',
            amount: '100.00',
            amountSide: 'target',
            paymentMethodData: {
                AccountHolderAddress: { State: 'NJ' },
                AccountHolderName: {},
                BankDetails: {},
                PaymentPurpose: 'Personal Remittance',
            },
            paymentMethodType: 'BankFedwire',
        });

        expect(prepared.kind).toBe('ready');
        expect(client.getQuote).toHaveBeenCalledWith(
            expect.objectContaining({ paymentMethod: 'method-BankFedwire' })
        );
    });
});
