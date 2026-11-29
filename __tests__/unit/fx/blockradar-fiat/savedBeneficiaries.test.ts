jest.mock('@/constants/env', () => ({
    __esModule: true,
    default: {
        NODE_ENV: 'test',
        BLOCKRADAR_PAYOUT_DETAILS_KEY:
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    },
}));

const rows: Array<Record<string, unknown>> = [];
let lastInsert: Record<string, unknown> | undefined;

const query = (result: () => unknown) => {
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    Object.assign(chain, {
        select: self,
        from: self,
        where: self,
        orderBy: self,
        limit: self,
        values: (value: Record<string, unknown>) => {
            lastInsert = value;
            return chain;
        },
        set: (value: Record<string, unknown>) => {
            Object.assign(rows[0] ?? {}, value);
            return chain;
        },
        returning: () => chain,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
            Promise.resolve(result()).then(resolve, reject),
    });
    return chain;
};

jest.mock('@/db/drizzle', () => ({
    db: {
        select: () => query(() => rows.slice()),
        insert: () => query(() => [{ id: 'saved-1' }]),
        update: () => query(() => undefined),
        delete: () => query(() => rows.splice(0, rows.length)),
    },
}));

import { describe, expect, it, beforeEach } from '@jest/globals';
import {
    deleteSavedBeneficiary,
    getSavedBeneficiary,
    listSavedBeneficiaries,
    saveBeneficiary,
} from '@/fx/blockradar-fiat/savedBeneficiaries';
import { openPaymentMethodData } from '@/fx/blockradar-fiat/sealedDetails';

const bank = {
    first_name: 'Ada',
    last_name: 'Obi',
    routing_number: '021000021',
    account_number: '000123456789',
    account_type: 'Checking' as const,
};
const address = {
    address: '1 Test Street',
    city: 'Testville',
    state: 'US-NY',
    post_code: '10001',
    payment_purpose: 'Personal Remittance',
};

describe('saved Blockradar beneficiaries', () => {
    beforeEach(() => {
        rows.length = 0;
        lastInsert = undefined;
    });

    it('seals bank details and stores only the last 4 in plaintext', async () => {
        const saved = await saveBeneficiary({
            userId: 'user-1',
            currency: 'USD',
            bank,
            address,
            nickname: 'Ada US',
        });

        expect(saved).toEqual({ id: 'saved-1', created: true });
        expect(lastInsert).toMatchObject({
            userId: 'user-1',
            currency: 'USD',
            nickname: 'Ada US',
            accountHolderName: 'Ada Obi',
            accountLast4: '6789',
        });
        expect(String(lastInsert?.sealedDetails)).toMatch(/^brfsealed:v1:/);
        expect(JSON.stringify(lastInsert)).not.toContain('000123456789');
        expect(openPaymentMethodData(lastInsert?.sealedDetails, 'user-1')).toMatchObject({
            bank,
            address,
            accountHolderType: 'Individual',
        });
    });

    it('stores and restores a Business legal name', async () => {
        const businessBank = {
            business_name: 'Acme LLC',
            routing_number: '021000021',
            account_number: '000123456789',
            account_type: 'Checking' as const,
        };

        await saveBeneficiary({
            userId: 'user-1',
            currency: 'USD',
            bank: businessBank,
            address,
            accountHolderType: 'Business',
        });

        expect(lastInsert).toMatchObject({
            nickname: 'Acme LLC',
            accountHolderName: 'Acme LLC',
            accountLast4: '6789',
        });
        expect(openPaymentMethodData(lastInsert?.sealedDetails, 'user-1')).toMatchObject({
            bank: businessBank,
            address,
            accountHolderType: 'Business',
        });
        expect(JSON.stringify(lastInsert)).not.toContain('first_name');
    });

    it('saves a GBP account without an address and masks the last 4', async () => {
        const gbBank = {
            first_name: 'Ada',
            last_name: 'Obi',
            sort_code: '123456',
            account_number: '12345678',
            bank_name: 'Barclays',
            payment_purpose: 'Personal Remittance',
        };

        const saved = await saveBeneficiary({
            userId: 'user-1',
            currency: 'GBP',
            bank: gbBank,
            nickname: 'Ada UK',
        });

        expect(saved).toEqual({ id: 'saved-1', created: true });
        expect(lastInsert).toMatchObject({
            userId: 'user-1',
            currency: 'GBP',
            nickname: 'Ada UK',
            accountHolderName: 'Ada Obi',
            accountLast4: '5678',
        });
        expect(JSON.stringify(lastInsert)).not.toContain('12345678');
        expect(openPaymentMethodData(lastInsert?.sealedDetails, 'user-1')).toMatchObject({
            bank: gbBank,
            accountHolderType: 'Individual',
        });
    });

    it('reuses a fingerprint match instead of inserting a duplicate', async () => {
        rows.push({ id: 'existing' });

        const saved = await saveBeneficiary({
            userId: 'user-1',
            currency: 'USD',
            bank,
            address,
        });

        expect(saved).toEqual({ id: 'existing', created: false });
        expect(lastInsert).toBeUndefined();
    });

    it('deletes only the matching saved account', async () => {
        rows.push({ id: 'saved-1' });
        await expect(deleteSavedBeneficiary('user-1', 'saved-1')).resolves.toBe(true);
        expect(rows).toEqual([]);
    });
});

describe('getSavedBeneficiary', () => {
    it('returns null when the sealed payload is missing', async () => {
        rows.length = 0;
        await expect(getSavedBeneficiary('user-1', 'missing')).resolves.toBeNull();
    });
});

describe('listSavedBeneficiaries labels', () => {
    it('masks the last 4 on list rows', async () => {
        rows.length = 0;
        rows.push({
            id: 'saved-1',
            currency: 'USD',
            nickname: 'Ada US',
            accountHolderName: 'Ada Obi',
            accountLast4: '6789',
        });

        const listed = await listSavedBeneficiaries('user-1', 'USD');
        expect(listed).toEqual([
            expect.objectContaining({
                id: 'saved-1',
                nickname: 'Ada US',
                label: expect.stringContaining('•••• 6789'),
            }),
        ]);
        expect(listed[0].label).not.toContain('000123456789');
    });
});
