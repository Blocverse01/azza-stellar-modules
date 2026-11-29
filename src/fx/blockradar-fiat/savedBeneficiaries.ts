import crypto from 'node:crypto';
import { and, desc, eq, ilike } from 'drizzle-orm';
import { db } from '@/db/drizzle';
import { blockradarSavedBeneficiaries } from '@/db/schema/blockradar-saved-beneficiaries';
import type { AccountHolderType, PayoutAddress, PayoutBank } from './payoutForm';
import { accountHolderName, isGbBank, maskAccountNumber } from './payoutForm';
import type { BlockradarFiatCurrency } from './payout';
import { openPaymentMethodData, sealPaymentMethodData } from './sealedDetails';

export type SavedBeneficiaryDetails = {
    bank: PayoutBank;
    address?: PayoutAddress;
    accountHolderType: AccountHolderType;
};

export type SavedBeneficiaryListItem = {
    id: string;
    currency: BlockradarFiatCurrency;
    nickname: string;
    accountHolderName: string;
    accountLast4: string;
    label: string;
};

const detailsFingerprint = (currency: BlockradarFiatCurrency, bank: PayoutBank) => {
    const bankCode = isGbBank(bank)
        ? bank.sort_code
        : 'routing_number' in bank
          ? bank.routing_number
          : bank.institution_number;
    const branch = 'transit_number' in bank ? bank.transit_number : '';
    return crypto
        .createHash('sha256')
        .update(`${currency}:${bank.account_number}:${bankCode}:${branch}`)
        .digest('hex');
};

const listLabel = (row: { nickname: string; accountHolderName: string; accountLast4: string }) =>
    `${row.nickname} · ${row.accountHolderName} · ${maskAccountNumber(row.accountLast4.padStart(4, '0'))}`;

export const listAllSavedBeneficiaries = async (
    userId: string
): Promise<SavedBeneficiaryListItem[]> => {
    const [usd, cad, gbp] = await Promise.all([
        listSavedBeneficiaries(userId, 'USD'),
        listSavedBeneficiaries(userId, 'CAD'),
        listSavedBeneficiaries(userId, 'GBP'),
    ]);
    return [...usd, ...cad, ...gbp];
};

export const listSavedBeneficiaries = async (
    userId: string,
    currency: BlockradarFiatCurrency
): Promise<SavedBeneficiaryListItem[]> => {
    const rows = await db
        .select({
            id: blockradarSavedBeneficiaries.id,
            currency: blockradarSavedBeneficiaries.currency,
            nickname: blockradarSavedBeneficiaries.nickname,
            accountHolderName: blockradarSavedBeneficiaries.accountHolderName,
            accountLast4: blockradarSavedBeneficiaries.accountLast4,
        })
        .from(blockradarSavedBeneficiaries)
        .where(
            and(
                eq(blockradarSavedBeneficiaries.userId, userId),
                eq(blockradarSavedBeneficiaries.currency, currency)
            )
        )
        .orderBy(desc(blockradarSavedBeneficiaries.updatedAt));

    return rows.map((row) => ({
        ...row,
        currency: row.currency as BlockradarFiatCurrency,
        label: listLabel(row),
    }));
};

export const getSavedBeneficiary = async (
    userId: string,
    id: string
): Promise<SavedBeneficiaryDetails | null> => {
    const [row] = await db
        .select({
            userId: blockradarSavedBeneficiaries.userId,
            sealedDetails: blockradarSavedBeneficiaries.sealedDetails,
        })
        .from(blockradarSavedBeneficiaries)
        .where(
            and(
                eq(blockradarSavedBeneficiaries.id, id),
                eq(blockradarSavedBeneficiaries.userId, userId)
            )
        )
        .limit(1);
    if (!row) return null;
    const opened = openPaymentMethodData(row.sealedDetails, userId);
    if (!opened || typeof opened !== 'object') return null;
    const details = opened as Partial<SavedBeneficiaryDetails>;
    if (!details.bank) return null;
    return {
        bank: details.bank,
        address: details.address,
        accountHolderType: details.accountHolderType ?? 'Individual',
    };
};

const uniqueNickname = async (
    userId: string,
    currency: BlockradarFiatCurrency,
    preferred: string,
    last4: string
) => {
    const trimmed = preferred.trim() || 'Account';
    const [existing] = await db
        .select({ id: blockradarSavedBeneficiaries.id })
        .from(blockradarSavedBeneficiaries)
        .where(
            and(
                eq(blockradarSavedBeneficiaries.userId, userId),
                eq(blockradarSavedBeneficiaries.currency, currency),
                eq(blockradarSavedBeneficiaries.nickname, trimmed)
            )
        )
        .limit(1);
    if (!existing) return trimmed;
    return `${trimmed} ${last4}`;
};

export const saveBeneficiary = async (params: {
    userId: string;
    currency: BlockradarFiatCurrency;
    bank: PayoutBank;
    address?: PayoutAddress;
    accountHolderType?: AccountHolderType;
    nickname?: string;
}): Promise<{ id: string; created: boolean }> => {
    const holderName = accountHolderName(params.bank);
    const last4 = params.bank.account_number.slice(-4);
    const fingerprint = detailsFingerprint(params.currency, params.bank);
    const [existing] = await db
        .select({ id: blockradarSavedBeneficiaries.id })
        .from(blockradarSavedBeneficiaries)
        .where(
            and(
                eq(blockradarSavedBeneficiaries.userId, params.userId),
                eq(blockradarSavedBeneficiaries.currency, params.currency),
                eq(blockradarSavedBeneficiaries.fingerprint, fingerprint)
            )
        )
        .limit(1);
    if (existing) {
        await db
            .update(blockradarSavedBeneficiaries)
            .set({ updatedAt: new Date().toISOString() })
            .where(eq(blockradarSavedBeneficiaries.id, existing.id));
        return { id: existing.id, created: false };
    }

    const nickname = await uniqueNickname(
        params.userId,
        params.currency,
        params.nickname ?? accountHolderName(params.bank),
        last4
    );
    const [row] = await db
        .insert(blockradarSavedBeneficiaries)
        .values({
            userId: params.userId,
            currency: params.currency,
            nickname,
            accountHolderName: holderName,
            accountLast4: last4,
            fingerprint,
            sealedDetails: sealPaymentMethodData(
                {
                    bank: params.bank,
                    address: params.address,
                    accountHolderType: params.accountHolderType ?? 'Individual',
                },
                params.userId
            ),
        })
        .returning({ id: blockradarSavedBeneficiaries.id });
    return { id: row.id, created: true };
};

export const deleteSavedBeneficiary = async (userId: string, id: string): Promise<boolean> => {
    const deleted = await db
        .delete(blockradarSavedBeneficiaries)
        .where(
            and(
                eq(blockradarSavedBeneficiaries.id, id),
                eq(blockradarSavedBeneficiaries.userId, userId)
            )
        )
        .returning({ id: blockradarSavedBeneficiaries.id });
    return deleted.length > 0;
};

export const deleteSavedBeneficiaryByNickname = async (
    userId: string,
    nickname: string
): Promise<{ nickname: string; accountHolderName: string } | null> => {
    const [existing] = await db
        .select({
            id: blockradarSavedBeneficiaries.id,
            nickname: blockradarSavedBeneficiaries.nickname,
            accountHolderName: blockradarSavedBeneficiaries.accountHolderName,
        })
        .from(blockradarSavedBeneficiaries)
        .where(
            and(
                eq(blockradarSavedBeneficiaries.userId, userId),
                ilike(blockradarSavedBeneficiaries.nickname, nickname)
            )
        )
        .limit(1);
    if (!existing) return null;
    await db
        .delete(blockradarSavedBeneficiaries)
        .where(eq(blockradarSavedBeneficiaries.id, existing.id));
    return { nickname: existing.nickname, accountHolderName: existing.accountHolderName };
};
