import { describe, expect, it } from '@jest/globals';
import { BlockradarFiatApiError } from '@/fx/blockradar-fiat/errors';
import { quoteFailureDetails } from '@/fx/blockradar-fiat/quoteFailureLog';
import { REDACTED_LOG_VALUE } from '@/resources/logger/sanitize';

describe('quoteFailureDetails', () => {
    it('masks account numbers, routing numbers and names from a 400 body while keeping field names and the message', () => {
        const error = new BlockradarFiatApiError({
            message: 'Validation failed: AccountNumber 000123456789 is invalid',
            statusCode: 400,
            path: '/withdraw/fiat/payment-method/resolve',
            method: 'POST',
            outcome: 'rejected',
            code: 'bad_request',
            requestId: 'req-400',
            details: {
                code: 'bad_request',
                errors: [
                    {
                        field: 'AccountNumber',
                        message: 'AccountNumber 000123456789 is invalid',
                    },
                    { field: 'BankCode', value: '021000021' },
                ],
                AccountHolderName: {
                    AccountHolderType: 'Business',
                    Name: { FirstName: 'Ada', LastName: 'Obi' },
                    BusinessName: 'Ada Ventures LLC',
                },
                BankDetails: {
                    AccountNumber: '000123456789',
                    BankCode: '021000021',
                },
                AccountHolderAddress: {
                    Address: '1 Test Street',
                    Email: 'ada@example.com',
                    Phone: '+14155550123',
                },
            },
        });

        const logged = quoteFailureDetails(error);
        const json = JSON.stringify(logged);

        expect(logged.message).toBe('Validation failed: AccountNumber ••••6789 is invalid');
        expect(logged.endpoint).toBe('POST /withdraw/fiat/payment-method/resolve');
        expect(logged.statusCode).toBe(400);
        expect(logged.code).toBe('bad_request');
        expect(json).toContain('AccountNumber');
        expect(json).toContain('BankCode');
        expect(json).toContain('FirstName');
        expect(json).toContain('LastName');
        expect(json).toContain('BusinessName');
        expect(json).toContain('••••6789');
        expect(json).toContain('••••0021');
        expect(json).not.toContain('000123456789');
        expect(json).not.toContain('021000021');
        expect(json).not.toContain('Ada');
        expect(json).not.toContain('Obi');
        expect(json).not.toContain('Ada Ventures LLC');
        expect(json).not.toContain('1 Test Street');
        expect(json).not.toContain('ada@example.com');
        expect(json).not.toContain('+14155550123');
        expect(logged.details).toEqual(
            expect.objectContaining({
                errors: [
                    {
                        field: 'AccountNumber',
                        message: 'AccountNumber ••••6789 is invalid',
                    },
                    { field: 'BankCode', value: '••••0021' },
                ],
                AccountHolderName: {
                    AccountHolderType: 'Business',
                    Name: { FirstName: REDACTED_LOG_VALUE, LastName: REDACTED_LOG_VALUE },
                    BusinessName: REDACTED_LOG_VALUE,
                },
                BankDetails: {
                    AccountNumber: '••••6789',
                    BankCode: '••••0021',
                },
                AccountHolderAddress: {
                    Address: REDACTED_LOG_VALUE,
                    Email: REDACTED_LOG_VALUE,
                    Phone: REDACTED_LOG_VALUE,
                },
            })
        );
    });
});
