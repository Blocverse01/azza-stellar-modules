import {
    PAYMENT_PURPOSE_OPTIONS,
    REGION_OPTIONS,
    addressSchema,
    buildPaymentMethodData,
    caBankSchema,
    caBusinessBankSchema,
    formErrors,
    gbBankSchema,
    gbBusinessBankSchema,
    isValidRoutingNumber,
    maskAccountNumber,
    usBankSchema,
    usBusinessBankSchema,
} from '@/fx/blockradar-fiat/payoutForm';

const usBank = {
    first_name: 'Ada',
    last_name: 'Obi',
    routing_number: '021000021',
    account_number: '000123456789',
    account_type: 'Checking',
};

const caBank = {
    first_name: 'Ada',
    last_name: 'Obi',
    institution_number: '004',
    transit_number: '12345',
    account_number: '1234567',
    bank_name: '',
};

const usAddress = {
    address: '1 Test Street',
    city: 'Testville',
    state: 'US-NY',
    post_code: '10001',
    payment_purpose: 'Personal Remittance',
};

describe('isValidRoutingNumber', () => {
    it.each(['021000021', '011000015', '026009593'])('accepts %s', (routing) => {
        expect(isValidRoutingNumber(routing)).toBe(true);
    });

    it.each(['021000022', '12345678', '9000000005', 'abcdefghi'])('rejects %s', (routing) => {
        expect(isValidRoutingNumber(routing)).toBe(false);
    });
});

describe('usBankSchema', () => {
    it('accepts a valid account and keeps a leading zero in the routing number', () => {
        expect(usBankSchema.parse(usBank).routing_number).toBe('021000021');
    });

    it('enforces the 22-character ACH name limit', () => {
        const result = usBankSchema.safeParse({
            ...usBank,
            first_name: 'Adaobichukwu',
            last_name: 'Okonkwo-Eze',
        });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(formErrors(result.error)).toEqual({
                last_name: 'First and last name together must be 22 characters or fewer',
            });
        }
    });

    it('reports each bad field', () => {
        const result = usBankSchema.safeParse({
            ...usBank,
            routing_number: '021000022',
            account_number: '12',
            account_type: '',
        });

        expect(result.success).toBe(false);
        if (!result.success) {
            expect(Object.keys(formErrors(result.error)).sort()).toEqual([
                'account_number',
                'account_type',
                'routing_number',
            ]);
        }
    });
});

describe('gbBankSchema', () => {
    const gbBank = {
        first_name: 'Ada',
        last_name: 'Obi',
        sort_code: '12-34-56',
        account_number: '12345678',
        bank_name: 'Barclays',
        payment_purpose: 'Personal Remittance',
    };

    it('accepts a valid UK account and strips the sort code to 6 digits', () => {
        expect(gbBankSchema.parse(gbBank).sort_code).toBe('123456');
    });

    it.each(['12345', '1234567', 'abcdef'])('rejects sort code %s', (sort_code) => {
        expect(gbBankSchema.safeParse({ ...gbBank, sort_code }).success).toBe(false);
    });

    it('rejects an account number outside 5–20 digits', () => {
        expect(gbBankSchema.safeParse({ ...gbBank, account_number: '1234' }).success).toBe(false);
    });

    it('rejects a name that includes &', () => {
        expect(gbBankSchema.safeParse({ ...gbBank, first_name: 'Ada & Co' }).success).toBe(false);
        expect(
            gbBusinessBankSchema.safeParse({
                business_name: 'Ada & Sons',
                sort_code: '123456',
                account_number: '12345678',
                bank_name: 'Barclays',
                payment_purpose: 'Personal Remittance',
            }).success
        ).toBe(false);
    });
});

describe('caBankSchema', () => {
    it('accepts a valid account and drops an empty bank name', () => {
        expect(caBankSchema.parse(caBank).bank_name).toBeUndefined();
    });

    it.each([
        ['institution_number', '04'],
        ['transit_number', '1234'],
        ['account_number', '1234'],
        ['first_name', 'A'],
    ])('rejects a bad %s', (field, value) => {
        expect(caBankSchema.safeParse({ ...caBank, [field]: value }).success).toBe(false);
    });
});

describe('addressSchema', () => {
    it('validates ZIP codes and US states for USD', () => {
        expect(addressSchema('USD').safeParse(usAddress).success).toBe(true);
        expect(addressSchema('USD').safeParse({ ...usAddress, post_code: 'K1A 0B1' }).success).toBe(
            false
        );
        expect(addressSchema('USD').safeParse({ ...usAddress, state: 'CA-ON' }).success).toBe(
            false
        );
    });

    it('validates postal codes and provinces for CAD', () => {
        const caAddress = { ...usAddress, state: 'CA-ON', post_code: 'k1a0b1' };
        expect(addressSchema('CAD').safeParse(caAddress).success).toBe(true);
        expect(addressSchema('CAD').safeParse({ ...caAddress, post_code: '10001' }).success).toBe(
            false
        );
    });

    it('only accepts listed payment purposes', () => {
        expect(
            addressSchema('USD').safeParse({ ...usAddress, payment_purpose: 'Gambling' }).success
        ).toBe(false);
    });
});

const usBusinessBank = {
    business_name: 'Acme LLC',
    routing_number: '021000021',
    account_number: '000123456789',
    account_type: 'Checking',
};

const caBusinessBank = {
    business_name: 'Acme Canada Inc',
    institution_number: '004',
    transit_number: '12345',
    account_number: '1234567',
    bank_name: '',
};

describe('business bank schemas', () => {
    it('accepts a USD business name of at most 22 characters', () => {
        expect(usBusinessBankSchema.parse(usBusinessBank).business_name).toBe('Acme LLC');
        expect(
            usBusinessBankSchema.safeParse({ ...usBusinessBank, business_name: 'A'.repeat(23) })
                .success
        ).toBe(false);
    });

    it('accepts a CAD business name of 2–50 characters', () => {
        expect(caBusinessBankSchema.parse(caBusinessBank).business_name).toBe('Acme Canada Inc');
        expect(
            caBusinessBankSchema.safeParse({ ...caBusinessBank, business_name: 'A' }).success
        ).toBe(false);
    });
});

describe('buildPaymentMethodData', () => {
    it("matches Blockradar's BankAch schema for USD", () => {
        expect(
            buildPaymentMethodData({
                currency: 'USD',
                bank: usBankSchema.parse(usBank),
                address: addressSchema('USD').parse(usAddress),
            })
        ).toEqual({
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
    });

    it("matches Blockradar's BankLocal schema for CAD, with no address country", () => {
        const data = buildPaymentMethodData({
            currency: 'CAD',
            bank: caBankSchema.parse({ ...caBank, bank_name: 'RBC' }),
            address: addressSchema('CAD').parse({
                ...usAddress,
                state: 'CA-ON',
                post_code: 'k1a-0b1',
            }),
        });

        expect(data.BankDetails).toEqual({
            AccountNumber: '1234567',
            BankCode: '004',
            BranchCode: '12345',
            BankName: 'RBC',
        });
        expect(data.AccountHolderAddress).toEqual({
            Address: '1 Test Street',
            City: 'Testville',
            Country: 'CA',
            State: 'ON',
            PostalCode: 'K1A 0B1',
        });
    });

    it.each([
        ['USD', 'US-NJ', 'NJ'],
        ['USD', 'NJ', 'NJ'],
        ['CAD', 'CA-ON', 'ON'],
    ] as const)('sends %s address state %s as %s', (currency, state, expected) => {
        const address = {
            ...(currency === 'USD'
                ? addressSchema('USD').parse(usAddress)
                : addressSchema('CAD').parse({
                      ...usAddress,
                      state: 'CA-ON',
                      post_code: 'K1A 0B1',
                  })),
            state,
        };
        const data = buildPaymentMethodData({
            currency,
            bank: currency === 'USD' ? usBankSchema.parse(usBank) : caBankSchema.parse(caBank),
            address,
        } as Parameters<typeof buildPaymentMethodData>[0]);

        expect(data.AccountHolderAddress).toMatchObject({ State: expected });
    });

    it.each(['BankAch', 'BankFedwire'] as const)(
        'sends USD Business %s Name as a string, not FirstName/LastName',
        (paymentMethodType) => {
            const data = buildPaymentMethodData({
                currency: 'USD',
                bank: usBusinessBankSchema.parse(usBusinessBank),
                address: addressSchema('USD').parse(usAddress),
                paymentMethodType,
                accountHolderType: 'Business',
            });

            expect(data.AccountHolderName).toEqual({
                AccountHolderType: 'Business',
                Name: 'Acme LLC',
            });
            expect(JSON.stringify(data.AccountHolderName)).not.toContain('FirstName');
            expect(JSON.stringify(data.AccountHolderName)).not.toContain('LastName');
        }
    );

    it('sends CAD Business BankLocal Name as a string, not FirstName/LastName', () => {
        const data = buildPaymentMethodData({
            currency: 'CAD',
            bank: caBusinessBankSchema.parse({ ...caBusinessBank, bank_name: 'RBC' }),
            address: addressSchema('CAD').parse({
                ...usAddress,
                state: 'CA-ON',
                post_code: 'K1A 0B1',
            }),
            paymentMethodType: 'BankLocal',
            accountHolderType: 'Business',
        });

        expect(data.AccountHolderName).toEqual({
            AccountHolderType: 'Business',
            Name: 'Acme Canada Inc',
        });
        expect(JSON.stringify(data.AccountHolderName)).not.toContain('FirstName');
        expect(JSON.stringify(data.AccountHolderName)).not.toContain('LastName');
    });

    it.each(['BankAch', 'BankFedwire'] as const)(
        'keeps USD Individual %s Name as FirstName/LastName',
        (paymentMethodType) => {
            const data = buildPaymentMethodData({
                currency: 'USD',
                bank: usBankSchema.parse(usBank),
                address: addressSchema('USD').parse(usAddress),
                paymentMethodType,
                accountHolderType: 'Individual',
            });

            expect(data.AccountHolderName).toEqual({
                AccountHolderType: 'Individual',
                Name: { FirstName: 'Ada', LastName: 'Obi' },
            });
        }
    );

    it('keeps CAD Individual BankLocal Name as FirstName/LastName', () => {
        const data = buildPaymentMethodData({
            currency: 'CAD',
            bank: caBankSchema.parse(caBank),
            address: addressSchema('CAD').parse({
                ...usAddress,
                state: 'CA-ON',
                post_code: 'K1A 0B1',
            }),
            paymentMethodType: 'BankLocal',
            accountHolderType: 'Individual',
        });

        expect(data.AccountHolderName).toEqual({
            AccountHolderType: 'Individual',
            Name: { FirstName: 'Ada', LastName: 'Obi' },
        });
    });
});

describe('options', () => {
    it('lists every US state plus DC and every Canadian province and territory', () => {
        expect(REGION_OPTIONS.USD).toHaveLength(51);
        expect(REGION_OPTIONS.CAD).toHaveLength(13);
    });

    it('uses purpose values from the Blockradar CAD enum', () => {
        const cadEnum = new Set([
            'Personal Remittance',
            'Family Maintenance',
            'Transfer to own account',
            'Payment for Services',
            'Vendor / Contractor Payouts',
            'Salary',
            'Education-related student expenses',
            'Medical Treatment',
            'Payment of Property Rental',
            'Payments for imported goods',
        ]);
        expect(PAYMENT_PURPOSE_OPTIONS.every((option) => cadEnum.has(option.id))).toBe(true);
    });

    it('masks all but the last four digits', () => {
        expect(maskAccountNumber('000123456789')).toBe('•••• 6789');
    });
});
