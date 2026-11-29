const KEY_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const KEY_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        BLOCKRADAR_PAYOUT_DETAILS_KEY:
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY: undefined,
    },
}));

import env from '@/constants/env';
import {
    PayoutDetailsKeyMissingError,
    openPaymentMethodData,
    sealPaymentMethodData,
} from '@/fx/blockradar-fiat/sealedDetails';

const mutableEnv = env as unknown as Record<string, unknown>;
const details = { BankDetails: { AccountNumber: '000123456789' }, PaymentPurpose: 'Salary' };

afterEach(() => {
    mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_KEY = KEY_A;
    mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY = undefined;
});

describe('sealed payout details', () => {
    it('round-trips for the same user without exposing the plaintext', () => {
        const sealed = sealPaymentMethodData(details, 'user-1');

        expect(sealed).not.toContain('000123456789');
        expect(sealed).toMatch(/^brfsealed:v1:[0-9a-f]{8}:/);
        expect(openPaymentMethodData(sealed, 'user-1')).toEqual(details);
    });

    it('cannot be opened for another user', () => {
        expect(
            openPaymentMethodData(sealPaymentMethodData(details, 'user-1'), 'user-2')
        ).toBeUndefined();
    });

    it('uses a fresh IV each time', () => {
        expect(sealPaymentMethodData(details, 'user-1')).not.toBe(
            sealPaymentMethodData(details, 'user-1')
        );
    });

    it('still opens details sealed before a rotation while the previous key is configured', () => {
        const sealed = sealPaymentMethodData(details, 'user-1');
        mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_KEY = KEY_B;
        mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY = KEY_A;

        expect(openPaymentMethodData(sealed, 'user-1')).toEqual(details);

        mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY = undefined;
        expect(openPaymentMethodData(sealed, 'user-1')).toBeUndefined();
    });

    it('treats the same key entered in upper case as the same key', () => {
        const sealed = sealPaymentMethodData(details, 'user-1');
        mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_KEY = KEY_B;
        mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_PREVIOUS_KEY = KEY_A.toUpperCase();

        expect(openPaymentMethodData(sealed, 'user-1')).toEqual(details);
    });

    it('refuses tampered or foreign values', () => {
        const sealed = sealPaymentMethodData(details, 'user-1');
        const [, , kid, body] = sealed.split(':');
        const raw = Buffer.from(body, 'base64');
        raw[raw.length - 20] ^= 0xff;

        expect(
            openPaymentMethodData(`brfsealed:v1:${kid}:${raw.toString('base64')}`, 'user-1')
        ).toBeUndefined();
        expect(openPaymentMethodData(details, 'user-1')).toBeUndefined();
        expect(openPaymentMethodData('brfsealed:v1:deadbeef:AAAA', 'user-1')).toBeUndefined();
    });

    it('fails closed without a key', () => {
        mutableEnv.BLOCKRADAR_PAYOUT_DETAILS_KEY = undefined;
        expect(() => sealPaymentMethodData(details, 'user-1')).toThrow(
            PayoutDetailsKeyMissingError
        );
    });
});
