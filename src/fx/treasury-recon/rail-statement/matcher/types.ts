export const RAIL_IDS = [
    'safehaven',
    'palmpay',
    'honeycoin',
    'nuvion',
    'brails',
    'blockradar',
] as const;

export type RailId = (typeof RAIL_IDS)[number];

export type MatchKind = 'hard' | 'soft';

export type MatchKeyUsed =
    | 'payment_reference_idempotent_key'
    | 'session_id_provider_transaction_id'
    | 'amount_destination_time';

export type RailExceptionType =
    | 'unmatched_provider_payout'
    | 'unmatched_azza_payout'
    | 'dual_rail_success';

export interface ProviderStatementRow {
    id: string;
    rail: string;
    source: string;
    providerRowId: string;
    sessionId: string | null;
    paymentReference: string | null;
    transferType: string | null;
    status: string | null;
    isReversed: boolean | null;
    amountNative: number;
    currency: string;
    debitAccountNumber: string | null;
    creditAccountNumber: string | null;
    destinationInstitutionCode: string | null;
    providerOccurredAt: string | null;
}

export interface AzzaPayoutRow {
    transactionId: string;
    idempotentKey: string | null;
    status: string;
    localAmount: number;
    localCurrencySymbol: string;
    usdAmount: number;
    destinationAccountNumber: string | null;
    destinationBankCode: string | null;
    createdAt: string;
    providerTransactionIds: string[];
}

export interface MatchLink {
    kind: MatchKind;
    keyUsed: MatchKeyUsed;
    rail: string;
    providerRowId: string;
    providerId: string;
    azzaTransactionId: string;
    sessionId: string | null;
    paymentReference: string | null;
    idempotentKey: string | null;
    amountNative: number;
    currency: string;
    autoClosed: false;
}

export interface ExceptionCandidate {
    type: RailExceptionType;
    reconDate: string;
    rail: string;
    venueId: string;
    matchKey: string;
    amountNative: string;
    amountUsd?: string;
    asset: string;
    idempotentKey?: string;
    providerSessionIds?: string[];
    linkedEventIds: string[];
    description: string;
    metadata: Record<string, unknown>;
}

export interface MatchRunInput {
    reconDate: string;
    providerRows: ProviderStatementRow[];
    azzaPayouts: AzzaPayoutRow[];
}

export interface MatchRunResult {
    reconDate: string;
    hardMatches: MatchLink[];
    softProposals: MatchLink[];
    dualRail: ExceptionCandidate[];
    unmatchedProvider: ExceptionCandidate[];
    unmatchedAzza: ExceptionCandidate[];
    deferred: {
        providerRowIds: string[];
        azzaTransactionIds: string[];
    };
}

export interface RailAdapter {
    rail: RailId;
    venueId: string;
    tPlusNDays: number;
    isSuccessStatus: (status: string | null) => boolean;
}
