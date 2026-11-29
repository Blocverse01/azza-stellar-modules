import { describe, expect, it } from '@jest/globals';
import { FALLBACK_PAYMENT_METHOD_SCHEMAS } from '@/fx/blockradar-fiat/paymentMethodSchema';
import {
    arrivalCopy,
    discoverPayoutMethods,
    filterSelectableMethods,
    methodChoiceLine,
    methodMeetsAmount,
    methodTitle,
    type DiscoveredPaymentMethod,
} from '@/fx/blockradar-fiat/paymentMethods';

const method = (
    type: DiscoveredPaymentMethod['paymentMethodType'],
    overrides: Partial<DiscoveredPaymentMethod> = {}
): DiscoveredPaymentMethod => ({
    id: `id-${type}`,
    paymentMethodType: type,
    schema: FALLBACK_PAYMENT_METHOD_SCHEMAS[type === 'BankLocal' ? 'BankLocal' : type],
    ...overrides,
});

describe('payment method selection', () => {
    it('keeps ACH and Fedwire for USD and drops other types', () => {
        const selected = filterSelectableMethods(
            [method('BankAch'), method('BankFedwire'), method('BankLocal')],
            'USD'
        );
        expect(selected.map((row) => row.paymentMethodType)).toEqual(['BankAch', 'BankFedwire']);
    });

    it('keeps only the local bank method for CAD', () => {
        const selected = filterSelectableMethods([method('BankAch'), method('BankLocal')], 'CAD');
        expect(selected.map((row) => row.paymentMethodType)).toEqual(['BankLocal']);
    });

    it('keeps only the local bank method for GBP', () => {
        const selected = filterSelectableMethods(
            [method('BankAch'), method('BankFedwire'), method('BankLocal')],
            'GBP'
        );
        expect(selected.map((row) => row.paymentMethodType)).toEqual(['BankLocal']);
    });

    it('skips a method whose minimum is above the amount', () => {
        expect(methodMeetsAmount({ minAmount: 100 }, 50)).toBe(false);
        expect(
            filterSelectableMethods(
                [method('BankAch', { minAmount: 10 }), method('BankFedwire', { minAmount: 100 })],
                'USD',
                50
            ).map((row) => row.paymentMethodType)
        ).toEqual(['BankAch']);
    });

    it('skips a method whose maximum is below the amount', () => {
        expect(
            filterSelectableMethods(
                [method('BankAch', { maxAmount: 40 }), method('BankFedwire', { minAmount: 50 })],
                'USD',
                80
            ).map((row) => row.paymentMethodType)
        ).toEqual(['BankFedwire']);
    });

    it('labels ACH and Fedwire with arrival and fee for the WhatsApp choice', () => {
        expect(methodTitle('BankAch')).toBe('ACH');
        expect(methodTitle('BankFedwire')).toBe('Fedwire');
        expect(methodTitle('BankLocal')).toBe('CAD bank');
        expect(methodTitle('BankLocal', 'CAD')).toBe('CAD bank');
        expect(methodTitle('BankLocal', 'GBP')).toBe('UK bank');
        expect(arrivalCopy(method('BankAch', { processingSeconds: 86400 }))).toBe(
            'about 1 business day'
        );
        expect(arrivalCopy(method('BankFedwire', { estimatedArrivalTime: 3600 }))).toBe('same day');
        expect(methodChoiceLine(method('BankAch', { fee: '3', processingSeconds: 86400 }))).toBe(
            'ACH: about 1 business day, fee $3'
        );
        expect(
            methodChoiceLine(method('BankFedwire', { fee: '25.5', estimatedArrivalTime: 60 }))
        ).toBe('Fedwire: same day, fee $25.50');
    });
});

describe('discoverPayoutMethods', () => {
    it('returns ACH and Fedwire from a live list and attaches the fallback schema', async () => {
        const client = {
            getAssetId: jest.fn(async () => 'asset-usdc'),
            getRate: jest.fn(async () => ({ sessionId: 's-1', rate: '1' })),
            getPaymentMethods: jest.fn(async () => ({
                paymentMethods: [
                    {
                        id: 'm-ach',
                        paymentMethodType: 'BankAch',
                        fee: '3',
                        processingSeconds: 86400,
                    },
                    {
                        id: 'm-wire',
                        paymentMethodType: 'BankFedwire',
                        fee: '25',
                        estimatedArrivalTime: 3600,
                        minAmount: '100',
                    },
                    { id: 'm-swift', paymentMethodType: 'BankSwift' },
                ],
            })),
            getPaymentMethodRequirements: jest.fn(async (_params?: unknown) => {
                throw new Error('offline');
            }),
        };

        const methods = await discoverPayoutMethods(client, {
            customerId: 'cust-1',
            currency: 'USD',
            probeAmount: '100.00',
            amountSide: 'target',
        });

        expect(methods.map((row) => row.paymentMethodType)).toEqual(['BankAch', 'BankFedwire']);
        expect(methods[1]).toMatchObject({ id: 'm-wire', minAmount: 100, fee: '25' });
        expect(methods[0].schema).toEqual(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch);
        expect(client.getPaymentMethodRequirements).toHaveBeenCalledWith({
            sessionId: 's-1',
            paymentMethod: 'm-ach',
        });
    });

    it('falls back to ACH when discovery fails', async () => {
        const methods = await discoverPayoutMethods(
            {
                getAssetId: jest.fn(async () => {
                    throw new Error('down');
                }),
                getRate: jest.fn(),
                getPaymentMethods: jest.fn(),
            },
            {
                customerId: 'cust-1',
                currency: 'USD',
                probeAmount: '10.00',
                amountSide: 'target',
            }
        );

        expect(methods).toHaveLength(1);
        expect(methods[0].paymentMethodType).toBe('BankAch');
    });

    it('keeps only BankLocal for GBP and drops SWIFT/SEPA, using the GB fallback schema', async () => {
        const client = {
            getAssetId: jest.fn(async () => 'asset-usdc'),
            getRate: jest.fn(async () => ({ sessionId: 's-gb', rate: '0.74' })),
            getPaymentMethods: jest.fn(async () => ({
                paymentMethods: [
                    { id: 'm-local', paymentMethodType: 'BankLocal' },
                    { id: 'm-swift', paymentMethodType: 'BankSwift' },
                    { id: 'm-sepa', paymentMethodType: 'BankSepa' },
                ],
            })),
            getPaymentMethodRequirements: jest.fn(async () => {
                throw new Error('offline');
            }),
        };

        const methods = await discoverPayoutMethods(client, {
            customerId: 'cust-1',
            currency: 'GBP',
            probeAmount: '15.00',
            amountSide: 'target',
        });

        expect(methods.map((row) => row.paymentMethodType)).toEqual(['BankLocal']);
        expect(methods[0].schema).toEqual(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp);
        expect(methods[0].schema).not.toEqual(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal);
    });

    it('falls back to the GB BankLocal schema when GBP discovery fails', async () => {
        const methods = await discoverPayoutMethods(
            {
                getAssetId: jest.fn(async () => {
                    throw new Error('down');
                }),
                getRate: jest.fn(),
                getPaymentMethods: jest.fn(),
            },
            {
                customerId: 'cust-1',
                currency: 'GBP',
                probeAmount: '15.00',
                amountSide: 'target',
            }
        );

        expect(methods).toHaveLength(1);
        expect(methods[0].paymentMethodType).toBe('BankLocal');
        expect(methods[0].schema).toEqual(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp);
    });
});
