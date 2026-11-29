import { createHash } from 'node:crypto';
import type { BlockradarTransactionListItem } from '@/fx/blockradar/types';
import { stripHoneyCoinReferencePrefix } from '@/fx/honeycoin/transactions-list';
import type { HoneyCoinTransactionListItem } from '@/fx/honeycoin/types';
import { koboToNaira } from '@/fx/palmpay/utils';
import type {
    SafeHavenListedAccount,
    SafeHavenStatementListItem,
    SafeHavenTransferListItem,
} from '@/fx/safehaven/types';
import { fromZonedTime } from 'date-fns-tz';
import { LAGOS_TIME_ZONE } from './dates';
import {
    PALMPAY_CSV_HEADER_ALIASES,
    type PalmPayCsvCanonicalField,
    normalizePalmPayCsvHeader,
} from './parsePalmPayCsv';

export const SAFEHAVEN_RAIL = 'safehaven';
export const HONEYCOIN_RAIL = 'honeycoin';
export const PALMPAY_RAIL = 'palmpay';
export const BLOCKRADAR_RAIL = 'blockradar';
export const TRANSFERS_SOURCE = 'transfers';
export const STATEMENT_SOURCE = 'statement';
export const TRANSACTIONS_SOURCE = 'transactions';

export type SafeHavenAzzaAccountRole = 'payout_main' | 'collection';

export interface SafeHavenAzzaAccountTag {
    role: SafeHavenAzzaAccountRole;
    accountId: string;
    accountNumberLast4: string;
}

export type RailStatementRail =
    | typeof SAFEHAVEN_RAIL
    | typeof HONEYCOIN_RAIL
    | typeof PALMPAY_RAIL
    | typeof BLOCKRADAR_RAIL;
export type RailStatementSource =
    | typeof TRANSFERS_SOURCE
    | typeof STATEMENT_SOURCE
    | typeof TRANSACTIONS_SOURCE;

export interface NormalizedRailStatementRow {
    rail: RailStatementRail;
    source: RailStatementSource;
    providerRowId: string;
    sessionId: string | null;
    paymentReference: string | null;
    transferType: string | null;
    status: string | null;
    isReversed: boolean | null;
    amountNative: number;
    currency: string;
    feesNative: number | null;
    debitAccountNumber: string | null;
    creditAccountNumber: string | null;
    creditAccountName: string | null;
    destinationInstitutionCode: string | null;
    narration: string | null;
    providerOccurredAt: string | null;
    rawPayload: Record<string, unknown>;
    payloadHash: string;
}

export function hashProviderPayload(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function emptyToNull(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function digitsOnlyAccount(accountNumber: string | null | undefined): string | null {
    const digits = (accountNumber ?? '').replace(/\D/g, '');
    return digits.length > 0 ? digits : null;
}

export function maskAccountLast4(accountNumber: string | null | undefined): string | null {
    const digits = digitsOnlyAccount(accountNumber);
    if (!digits || digits.length < 4) return null;
    return digits.slice(-4);
}

function withAzzaAccount(
    payload: Record<string, unknown>,
    tag?: SafeHavenAzzaAccountTag
): Record<string, unknown> {
    if (!tag) return payload;
    return { ...payload, azzaAccount: tag };
}

function asAccount(
    value: SafeHavenListedAccount | string | undefined
): SafeHavenListedAccount | null {
    if (!value) return null;
    if (typeof value === 'string') return { _id: value };
    return value;
}

function asAmount(value: unknown): number {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
}

function asIsoTimestamp(value: unknown): string | null {
    if (typeof value !== 'string' || value.trim() === '') return null;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function providerRowId(raw: Record<string, unknown>, fallbackParts: Array<string | null>): string {
    const id = emptyToNull(raw._id);
    if (id) return id;
    const fallback = fallbackParts.filter((part): part is string => !!part).join(':');
    if (fallback) return fallback;
    return hashProviderPayload(raw);
}

export function normalizeSafeHavenTransfer(
    raw: SafeHavenTransferListItem,
    tag?: SafeHavenAzzaAccountTag
): NormalizedRailStatementRow {
    const record = raw as SafeHavenTransferListItem & Record<string, unknown>;
    const account = asAccount(raw.account);
    const sessionId = emptyToNull(raw.sessionId);
    const paymentReference = emptyToNull(raw.paymentReference);
    const transferType = emptyToNull(raw.type);
    const payload = withAzzaAccount({ ...record }, tag);
    const creditAccountName =
        transferType === 'Inwards'
            ? (emptyToNull(raw.debitAccountName) ?? emptyToNull(raw.creditAccountName))
            : emptyToNull(raw.creditAccountName);

    return {
        rail: SAFEHAVEN_RAIL,
        source: TRANSFERS_SOURCE,
        providerRowId: providerRowId(record, [sessionId, paymentReference]),
        sessionId,
        paymentReference,
        transferType,
        status: emptyToNull(raw.status),
        isReversed: typeof raw.isReversed === 'boolean' ? raw.isReversed : null,
        amountNative: asAmount(raw.amount),
        currency: emptyToNull(account?.currencyCode) ?? 'NGN',
        feesNative: raw.fees === undefined ? null : asAmount(raw.fees),
        debitAccountNumber: emptyToNull(raw.debitAccountNumber),
        creditAccountNumber: emptyToNull(raw.creditAccountNumber),
        creditAccountName,
        destinationInstitutionCode: emptyToNull(raw.destinationInstitutionCode),
        narration: emptyToNull(raw.narration),
        providerOccurredAt: asIsoTimestamp(raw.createdAt) ?? asIsoTimestamp(record.transactionDate),
        rawPayload: payload,
        payloadHash: hashProviderPayload(payload),
    };
}

export function normalizeSafeHavenStatement(
    raw: SafeHavenStatementListItem,
    tag?: SafeHavenAzzaAccountTag
): NormalizedRailStatementRow {
    const record = raw as SafeHavenStatementListItem & Record<string, unknown>;
    const account = asAccount(raw.account);
    const paymentReference = emptyToNull(raw.paymentReference);
    const transferType = emptyToNull(raw.type);
    const accountNumber = emptyToNull(account?.accountNumber);
    const payload = withAzzaAccount({ ...record }, tag);

    return {
        rail: SAFEHAVEN_RAIL,
        source: STATEMENT_SOURCE,
        providerRowId: providerRowId(record, [paymentReference, emptyToNull(raw.transactionDate)]),
        sessionId: null,
        paymentReference,
        transferType,
        status: null,
        isReversed: typeof raw.isReversal === 'boolean' ? raw.isReversal : null,
        amountNative: asAmount(raw.amount),
        currency: emptyToNull(account?.currencyCode) ?? 'NGN',
        feesNative: null,
        debitAccountNumber: transferType === 'Debit' ? accountNumber : null,
        creditAccountNumber: transferType === 'Credit' ? accountNumber : null,
        creditAccountName: transferType === 'Credit' ? emptyToNull(account?.accountName) : null,
        destinationInstitutionCode: null,
        narration: emptyToNull(raw.narration),
        providerOccurredAt: asIsoTimestamp(raw.transactionDate) ?? asIsoTimestamp(raw.valueDate),
        rawPayload: payload,
        payloadHash: hashProviderPayload(payload),
    };
}

export function normalizeHoneyCoinTransaction(
    raw: HoneyCoinTransactionListItem,
    referencePrefix = ''
): NormalizedRailStatementRow {
    const record = raw as HoneyCoinTransactionListItem & Record<string, unknown>;
    const transactionId = emptyToNull(raw.transactionId);
    const rawExternalReference = emptyToNull(raw.externalReference);
    const paymentReference = rawExternalReference
        ? emptyToNull(stripHoneyCoinReferencePrefix(rawExternalReference, referencePrefix))
        : null;
    const beneficiary =
        raw.beneficiary && typeof raw.beneficiary === 'object' ? raw.beneficiary : undefined;
    const fee = raw.fee && typeof raw.fee === 'object' ? raw.fee : undefined;
    const payload = { ...record };

    // sessionId ← transactionId (Azza providerTransactionId); paymentReference ← stripped externalReference.
    return {
        rail: HONEYCOIN_RAIL,
        source: TRANSACTIONS_SOURCE,
        providerRowId: transactionId ?? providerRowId(record, [paymentReference]),
        sessionId: transactionId,
        paymentReference,
        transferType: emptyToNull(raw.type),
        status: emptyToNull(raw.status) ?? emptyToNull(raw.chargeStatus),
        isReversed: null,
        amountNative: asAmount(raw.amount ?? raw.receiverAmount ?? raw.senderAmount),
        currency:
            emptyToNull(raw.currency) ??
            emptyToNull(raw.receiverCurrency) ??
            emptyToNull(raw.senderCurrency) ??
            'KES',
        feesNative: fee?.feeAmount === undefined ? null : asAmount(fee.feeAmount),
        debitAccountNumber: null,
        creditAccountNumber: emptyToNull(beneficiary?.accountNumber),
        creditAccountName: emptyToNull(beneficiary?.accountName),
        destinationInstitutionCode: emptyToNull(beneficiary?.bankCode),
        narration: emptyToNull(raw.destination),
        providerOccurredAt: asIsoTimestamp(raw.fullTimestamp),
        rawPayload: payload,
        payloadHash: hashProviderPayload(payload),
    };
}

const PALMPAY_ORDER_STATUS_LABELS: Record<string, string> = {
    '0': 'unpaid',
    '1': 'paying',
    '2': 'success',
    '3': 'fail',
    '4': 'close',
};

function asCellString(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return emptyToNull(value);
}

function pickPalmPayField(
    byNorm: Map<string, unknown>,
    field: PalmPayCsvCanonicalField
): string | null {
    for (const alias of PALMPAY_CSV_HEADER_ALIASES[field]) {
        if (!byNorm.has(alias)) continue;
        const cell = asCellString(byNorm.get(alias));
        if (cell) return cell;
    }
    return null;
}

function parsePalmPayAmount(value: string | null): number {
    if (!value) return 0;
    const cleaned = value.replace(/[^0-9.-]/g, '');
    return asAmount(cleaned);
}

function parsePalmPayBoolean(value: string | null): boolean | null {
    if (!value) return null;
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', '1', 'reversed', 'reversal'].includes(normalized)) return true;
    if (['false', 'no', '0'].includes(normalized)) return false;
    return null;
}

function mapPalmPayStatus(value: string | null): string | null {
    if (!value) return null;
    const trimmed = value.trim();
    return PALMPAY_ORDER_STATUS_LABELS[trimmed] ?? trimmed;
}

function hasExplicitTimeZone(value: string): boolean {
    return /[zZ]$/.test(value) || /[+-]\d{2}:?\d{2}$/.test(value);
}

function asPalmPayTimestamp(value: string | null): string | null {
    if (!value) return null;
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
        const numeric = Number(trimmed);
        const millis = trimmed.length === 13 ? numeric : numeric * 1000;
        const date = new Date(millis);
        return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }

    if (hasExplicitTimeZone(trimmed)) {
        return asIsoTimestamp(trimmed);
    }

    const lagosMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (lagosMatch) {
        const time = lagosMatch[2]
            ? `${lagosMatch[2]}:${lagosMatch[3]}:${lagosMatch[4] ?? '00'}`
            : '00:00:00';
        const zoned = fromZonedTime(`${lagosMatch[1]}T${time}`, LAGOS_TIME_ZONE);
        return Number.isNaN(zoned.getTime()) ? null : zoned.toISOString();
    }

    const dmyMatch = trimmed.match(
        /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/
    );
    if (dmyMatch) {
        const day = dmyMatch[1].padStart(2, '0');
        const month = dmyMatch[2].padStart(2, '0');
        const year = dmyMatch[3];
        const time = dmyMatch[4]
            ? `${dmyMatch[4]}:${dmyMatch[5]}:${dmyMatch[6] ?? '00'}`
            : '00:00:00';
        const zoned = fromZonedTime(`${year}-${month}-${day}T${time}`, LAGOS_TIME_ZONE);
        return Number.isNaN(zoned.getTime()) ? null : zoned.toISOString();
    }

    return null;
}

export function normalizePalmPayStatementRow(
    raw: Record<string, unknown>
): NormalizedRailStatementRow {
    const byNorm = new Map<string, unknown>();
    for (const [key, value] of Object.entries(raw)) {
        byNorm.set(normalizePalmPayCsvHeader(key), value);
    }

    const orderId = pickPalmPayField(byNorm, 'orderId');
    const orderNo = pickPalmPayField(byNorm, 'orderNo');
    const csvSessionId = pickPalmPayField(byNorm, 'sessionId');
    // Azza stores PalmPay providerTransactionId as orderNo (payout + webhook).
    const sessionId = orderNo ?? csvSessionId;
    const amountKobo = pickPalmPayField(byNorm, 'amountKobo');
    const amountNgn = pickPalmPayField(byNorm, 'amount');
    const feeKobo = pickPalmPayField(byNorm, 'feeKobo');
    const feeNgn = pickPalmPayField(byNorm, 'fee');
    const payload = { ...raw };

    return {
        rail: PALMPAY_RAIL,
        source: STATEMENT_SOURCE,
        providerRowId: orderNo ?? csvSessionId ?? orderId ?? hashProviderPayload(payload),
        sessionId,
        paymentReference: orderId,
        transferType: pickPalmPayField(byNorm, 'transferType') ?? 'Outwards',
        status: mapPalmPayStatus(pickPalmPayField(byNorm, 'status')),
        isReversed: parsePalmPayBoolean(pickPalmPayField(byNorm, 'isReversed')),
        amountNative: amountKobo
            ? koboToNaira(parsePalmPayAmount(amountKobo))
            : parsePalmPayAmount(amountNgn),
        currency: pickPalmPayField(byNorm, 'currency') ?? 'NGN',
        feesNative: feeKobo
            ? koboToNaira(parsePalmPayAmount(feeKobo))
            : feeNgn === null
              ? null
              : parsePalmPayAmount(feeNgn),
        debitAccountNumber: null,
        creditAccountNumber: pickPalmPayField(byNorm, 'payeeAccountNumber'),
        creditAccountName: pickPalmPayField(byNorm, 'payeeName'),
        destinationInstitutionCode: pickPalmPayField(byNorm, 'payeeBankCode'),
        narration: pickPalmPayField(byNorm, 'remark'),
        providerOccurredAt:
            asPalmPayTimestamp(pickPalmPayField(byNorm, 'completedTime')) ??
            asPalmPayTimestamp(pickPalmPayField(byNorm, 'createdTime')),
        rawPayload: payload,
        payloadHash: hashProviderPayload(payload),
    };
}

export function normalizeBlockradarTransaction(
    raw: BlockradarTransactionListItem,
    extras: { chain?: string; walletId?: string; addressId?: string | null; role?: string } = {}
): NormalizedRailStatementRow {
    const record = raw as BlockradarTransactionListItem & Record<string, unknown>;
    const providerId = emptyToNull(raw.id);
    const reference = emptyToNull(raw.reference);
    const hash = emptyToNull(raw.hash);
    const payload = { ...record, ...extras };

    // paymentReference ← Blockradar reference (Azza withdraw/debit/payout id).
    // sessionId ← on-chain hash, else Blockradar id (webhook stores both).
    return {
        rail: BLOCKRADAR_RAIL,
        source: TRANSACTIONS_SOURCE,
        providerRowId: providerId ?? providerRowId(record, [hash, reference]),
        sessionId: hash ?? providerId,
        paymentReference: reference,
        transferType: emptyToNull(raw.type),
        status: emptyToNull(raw.status),
        isReversed: null,
        amountNative: asAmount(raw.amount),
        currency: emptyToNull(raw.currency) ?? emptyToNull(raw.asset?.symbol) ?? 'USDC',
        feesNative:
            raw.fee === undefined && raw.gasFee === undefined
                ? null
                : asAmount(raw.fee ?? raw.gasFee),
        debitAccountNumber: emptyToNull(raw.senderAddress),
        creditAccountNumber: emptyToNull(raw.recipientAddress),
        creditAccountName: null,
        destinationInstitutionCode: emptyToNull(extras.chain),
        narration: emptyToNull(raw.note),
        providerOccurredAt: asIsoTimestamp(raw.createdAt) ?? asIsoTimestamp(raw.updatedAt),
        rawPayload: payload,
        payloadHash: hashProviderPayload(payload),
    };
}
