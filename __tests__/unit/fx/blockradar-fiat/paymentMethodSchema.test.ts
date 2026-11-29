import { describe, expect, it } from '@jest/globals';
import {
    FALLBACK_PAYMENT_METHOD_SCHEMAS,
    accountHolderTypesFromSchema,
    pruneToSchema,
    schemaAllowsBusiness,
    schemaForPaymentMethod,
    validateAgainstSchema,
} from '@/fx/blockradar-fiat/paymentMethodSchema';
import {
    addressSchema,
    buildPaymentMethodData,
    caBankSchema,
    caBusinessBankSchema,
    gbBankSchema,
    gbBusinessBankSchema,
    usBankSchema,
    usBusinessBankSchema,
} from '@/fx/blockradar-fiat/payoutForm';

const usBank = usBankSchema.parse({
    first_name: 'Ada',
    last_name: 'Obi',
    routing_number: '021000021',
    account_number: '000123456789',
    account_type: 'Checking',
});

const caBank = caBankSchema.parse({
    first_name: 'Ada',
    last_name: 'Obi',
    institution_number: '004',
    transit_number: '12345',
    account_number: '1234567',
    bank_name: 'RBC',
});

const usAddress = addressSchema('USD').parse({
    address: '1 Test Street',
    city: 'Testville',
    state: 'US-NY',
    post_code: '10001',
    payment_purpose: 'Personal Remittance',
});

const caAddress = addressSchema('CAD').parse({
    address: '1 Test Street',
    city: 'Toronto',
    state: 'CA-ON',
    post_code: 'M5V 2T6',
    payment_purpose: 'Personal Remittance',
});

describe('fallback payment-method schemas', () => {
    it('maps USD ACH collected input onto the BankAch fixture', () => {
        const data = buildPaymentMethodData({
            currency: 'USD',
            bank: usBank,
            address: usAddress,
            paymentMethodType: 'BankAch',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch,
        });

        expect(data).toEqual({
            AccountHolderName: {
                AccountHolderType: 'Individual',
                Name: { FirstName: 'Ada', LastName: 'Obi' },
            },
            AccountHolderAddress: {
                Address: '1 Test Street',
                City: 'Testville',
                Country: 'US',
                State: 'NY',
                PostalCode: '10001',
            },
            BankDetails: {
                AccountNumber: '000123456789',
                BankCode: '021000021',
                AccountType: 'Checking',
            },
            PaymentPurpose: 'Personal Remittance',
        });
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch)).toEqual([]);
    });

    it('maps USD Fedwire collected input onto the BankFedwire fixture', () => {
        const data = buildPaymentMethodData({
            currency: 'USD',
            bank: usBank,
            address: usAddress,
            paymentMethodType: 'BankFedwire',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankFedwire,
        });

        expect(data.BankDetails).toEqual({
            AccountNumber: '000123456789',
            BankCode: '021000021',
            AccountType: 'Checking',
        });
        expect(data.AccountHolderAddress).toMatchObject({ Country: 'US', State: 'NY' });
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankFedwire)).toEqual([]);
    });

    it('maps CAD collected input onto the BankLocal fixture, including Country CA', () => {
        const data = buildPaymentMethodData({
            currency: 'CAD',
            bank: caBank,
            address: caAddress,
            paymentMethodType: 'BankLocal',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal,
        });

        expect(data).toEqual({
            AccountHolderName: {
                AccountHolderType: 'Individual',
                Name: { FirstName: 'Ada', LastName: 'Obi' },
            },
            AccountHolderAddress: {
                Address: '1 Test Street',
                City: 'Toronto',
                Country: 'CA',
                State: 'ON',
                PostalCode: 'M5V 2T6',
            },
            BankDetails: {
                AccountNumber: '1234567',
                BankCode: '004',
                BranchCode: '12345',
                BankName: 'RBC',
            },
            PaymentPurpose: 'Personal Remittance',
        });
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal)).toEqual([]);
    });

    it('maps GBP collected input onto the GB BankLocal fixture, with no address', () => {
        const gbBank = gbBankSchema.parse({
            first_name: 'Ada',
            last_name: 'Obi',
            sort_code: '123456',
            account_number: '12345678',
            bank_name: 'Barclays',
            payment_purpose: 'Personal Remittance',
        });
        const data = buildPaymentMethodData({
            currency: 'GBP',
            bank: gbBank,
            paymentMethodType: 'BankLocal',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp,
        });

        expect(data).toEqual({
            AccountHolderName: {
                AccountHolderType: 'Individual',
                Name: { FirstName: 'Ada', LastName: 'Obi' },
            },
            BankDetails: {
                AccountNumber: '12345678',
                SortCode: '123456',
                BankName: 'Barclays',
            },
            PaymentPurpose: 'Personal Remittance',
        });
        expect(data).not.toHaveProperty('AccountHolderAddress');
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp)).toEqual(
            []
        );
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal).length).toBeGreaterThan(
            0
        );
    });

    it('does not reuse the Canadian BankLocal fallback for GBP', () => {
        expect(schemaForPaymentMethod('BankLocal', undefined, 'GBP')).toEqual(
            FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp
        );
        expect(schemaForPaymentMethod('BankLocal', undefined, 'CAD')).toEqual(
            FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal
        );
        expect(schemaForPaymentMethod('BankLocal', undefined, 'GBP')).not.toEqual(
            FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal
        );
    });

    it('drops extra fields the live schema does not accept', () => {
        const schema = {
            type: 'object',
            additionalProperties: false,
            required: ['BankDetails'],
            properties: {
                BankDetails: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['AccountNumber', 'BankCode'],
                    properties: {
                        AccountNumber: { type: 'string' },
                        BankCode: { type: 'string' },
                    },
                },
            },
        };
        const pruned = pruneToSchema(
            {
                BankDetails: {
                    AccountNumber: '1',
                    BankCode: '021000021',
                    AccountType: 'Checking',
                },
                Extra: 'nope',
            },
            schema
        );

        expect(pruned).toEqual({
            BankDetails: { AccountNumber: '1', BankCode: '021000021' },
        });
        expect(validateAgainstSchema(pruned, schema)).toEqual([]);
    });
});

describe('account holder type from schema', () => {
    it('allows Business on the fallback schemas', () => {
        expect(accountHolderTypesFromSchema(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch)).toEqual([
            'Individual',
            'Business',
        ]);
        expect(schemaAllowsBusiness(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch)).toBe(true);
        expect(schemaAllowsBusiness(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankFedwire)).toBe(true);
        expect(schemaAllowsBusiness(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal)).toBe(true);
        expect(schemaAllowsBusiness(FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp)).toBe(true);
    });

    it('detects Business when the live schema enum includes it', () => {
        const schema = {
            properties: {
                AccountHolderName: {
                    properties: {
                        AccountHolderType: { type: 'string', enum: ['Individual', 'Business'] },
                    },
                },
            },
        };
        expect(accountHolderTypesFromSchema(schema)).toEqual(['Individual', 'Business']);
        expect(schemaAllowsBusiness(schema)).toBe(true);
    });
});

// AccountHolderName fragment from Noah prod US BankAch Out t6f2c:
// https://github.com/noah-labs/public-schemas/blob/main/prod/75a47af08a.json
const noahBankAchHolderName = {
    allOf: [
        {
            if: { properties: { AccountHolderType: { const: 'Individual' } } },
            then: {
                properties: {
                    Name: {
                        type: 'object',
                        required: ['FirstName', 'LastName'],
                        properties: {
                            FirstName: { type: 'string', minLength: 1 },
                            LastName: { type: 'string', minLength: 1 },
                        },
                    },
                },
                required: ['Name'],
            },
        },
        {
            if: { properties: { AccountHolderType: { const: 'Business' } } },
            then: {
                properties: {
                    Name: { type: 'string', minLength: 1, maxLength: 22, title: 'Business name' },
                },
                required: ['Name'],
            },
        },
    ],
    properties: {
        AccountHolderType: { enum: ['Individual', 'Business'], type: 'string' },
    },
    required: ['AccountHolderType'],
    type: 'object',
};

describe('Business vs Individual against live-shaped schemas', () => {
    const usBusiness = usBusinessBankSchema.parse({
        business_name: 'Acme LLC',
        routing_number: '021000021',
        account_number: '000123456789',
        account_type: 'Checking',
    });
    const caBusiness = caBusinessBankSchema.parse({
        business_name: 'Acme Canada Inc',
        institution_number: '004',
        transit_number: '12345',
        account_number: '1234567',
        bank_name: 'RBC',
    });

    it.each(['BankAch', 'BankFedwire'] as const)(
        'validates USD Business %s with Name as a string',
        (paymentMethodType) => {
            const data = buildPaymentMethodData({
                currency: 'USD',
                bank: usBusiness,
                address: usAddress,
                paymentMethodType,
                accountHolderType: 'Business',
                schema: FALLBACK_PAYMENT_METHOD_SCHEMAS[paymentMethodType],
            });

            expect(data.AccountHolderName).toEqual({
                AccountHolderType: 'Business',
                Name: 'Acme LLC',
            });
            expect(
                validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS[paymentMethodType])
            ).toEqual([]);
        }
    );

    it('validates CAD Business BankLocal with Name as a string', () => {
        const data = buildPaymentMethodData({
            currency: 'CAD',
            bank: caBusiness,
            address: caAddress,
            paymentMethodType: 'BankLocal',
            accountHolderType: 'Business',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal,
        });

        expect(data.AccountHolderName).toEqual({
            AccountHolderType: 'Business',
            Name: 'Acme Canada Inc',
        });
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocal)).toEqual([]);
    });

    it('validates GBP Business BankLocal with Name as a string and no address', () => {
        const gbBusiness = gbBusinessBankSchema.parse({
            business_name: 'Acme UK Ltd',
            sort_code: '123456',
            account_number: '12345678',
            bank_name: 'Barclays',
            payment_purpose: 'Payment for Services',
        });
        const data = buildPaymentMethodData({
            currency: 'GBP',
            bank: gbBusiness,
            paymentMethodType: 'BankLocal',
            accountHolderType: 'Business',
            schema: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp,
        });

        expect(data.AccountHolderName).toEqual({
            AccountHolderType: 'Business',
            Name: 'Acme UK Ltd',
        });
        expect(data).not.toHaveProperty('AccountHolderAddress');
        expect(validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS.BankLocalGbp)).toEqual(
            []
        );
    });

    it.each(['BankAch', 'BankFedwire'] as const)(
        'validates USD Individual %s with FirstName/LastName',
        (paymentMethodType) => {
            const data = buildPaymentMethodData({
                currency: 'USD',
                bank: usBank,
                address: usAddress,
                paymentMethodType,
                accountHolderType: 'Individual',
                schema: FALLBACK_PAYMENT_METHOD_SCHEMAS[paymentMethodType],
            });

            expect(data.AccountHolderName).toEqual({
                AccountHolderType: 'Individual',
                Name: { FirstName: 'Ada', LastName: 'Obi' },
            });
            expect(
                validateAgainstSchema(data, FALLBACK_PAYMENT_METHOD_SCHEMAS[paymentMethodType])
            ).toEqual([]);
        }
    );

    it('keeps Business Name when pruning a Noah allOf live schema', () => {
        const schema = {
            type: 'object',
            required: ['AccountHolderName', 'AccountHolderAddress', 'BankDetails', 'PaymentPurpose'],
            properties: {
                AccountHolderName: noahBankAchHolderName,
                AccountHolderAddress: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch.properties
                    ?.AccountHolderAddress,
                BankDetails: FALLBACK_PAYMENT_METHOD_SCHEMAS.BankAch.properties?.BankDetails,
                PaymentPurpose: { type: 'string', minLength: 1 },
            },
        };
        const data = buildPaymentMethodData({
            currency: 'USD',
            bank: usBusiness,
            address: usAddress,
            paymentMethodType: 'BankAch',
            accountHolderType: 'Business',
            schema,
        });

        expect(data.AccountHolderName).toEqual({
            AccountHolderType: 'Business',
            Name: 'Acme LLC',
        });
    });
});
