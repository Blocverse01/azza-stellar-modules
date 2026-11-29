import {
    SAFEHAVEN_COLLECTION_ACCOUNT_NUMBER,
    SAFEHAVEN_PAYOUT_ACCOUNT_NUMBER,
} from '@/app/NigeriaBanks/SafeHaven/constants';
import { digitsOnlyAccount, SAFEHAVEN_RAIL } from '../normalize';

export interface DailyMoneyCheckScopeRow {
    rail: string;
    transferType?: string | null;
    debitAccountNumber?: string | null;
    creditAccountNumber?: string | null;
}

/**
 * Daily money check matches SafeHaven payout-account outwards/debits only.
 * Collection rows and inwards credits are ingested for the provider ledger
 * and must not open payout↔rail exceptions.
 */
export function isSafeHavenDailyMoneyCheckRow(
    row: DailyMoneyCheckScopeRow,
    payoutAccountNumber: string = SAFEHAVEN_PAYOUT_ACCOUNT_NUMBER,
    collectionAccountNumber: string = SAFEHAVEN_COLLECTION_ACCOUNT_NUMBER
): boolean {
    if (row.rail !== SAFEHAVEN_RAIL) return true;

    const type = (row.transferType ?? '').trim().toLowerCase();
    if (type === 'inwards') return false;

    const debit = digitsOnlyAccount(row.debitAccountNumber);
    const credit = digitsOnlyAccount(row.creditAccountNumber);
    const payout = digitsOnlyAccount(payoutAccountNumber);
    const collection = digitsOnlyAccount(collectionAccountNumber);

    const ownAccount =
        type === 'outwards' || type === 'debit'
            ? debit
            : type === 'credit'
              ? credit
              : (debit ?? credit);

    if (ownAccount && collection && ownAccount === collection) return false;
    if (ownAccount && payout && ownAccount !== payout) return false;
    return true;
}

export function selectDailyMoneyCheckProviderRows<T extends DailyMoneyCheckScopeRow>(
    rows: readonly T[],
    payoutAccountNumber: string = SAFEHAVEN_PAYOUT_ACCOUNT_NUMBER,
    collectionAccountNumber: string = SAFEHAVEN_COLLECTION_ACCOUNT_NUMBER
): T[] {
    return rows.filter((row) =>
        isSafeHavenDailyMoneyCheckRow(row, payoutAccountNumber, collectionAccountNumber)
    );
}
