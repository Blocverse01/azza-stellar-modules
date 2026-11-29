import { DatabaseError } from '@/fx/shared/errors';
import { Context, Effect } from 'effect';
import { NormalizedRailStatementRow } from './normalize';

export interface RailStatementBatchRecord {
    id: string;
    rail: string;
    source: string;
    accountId: string | null;
    reconDate: string;
    fromDate: string;
    toDate: string;
    lookbackDays: number;
    transferType: string | null;
    statusFilter: string | null;
    pulledAt: string;
    pageCount: number;
    rowCount: number;
    rawPages: unknown[];
    payloadHash: string;
    retainUntil: string;
}

export interface PersistRailStatementInput {
    rail: string;
    source: string;
    accountId: string | null;
    reconDate: string;
    fromDate: string;
    toDate: string;
    lookbackDays: number;
    transferType: string | null;
    statusFilter: string | null;
    rawPages: unknown[];
    rows: NormalizedRailStatementRow[];
    pulledAt?: Date;
}

export interface PersistRailStatementResult {
    batch: RailStatementBatchRecord;
    upsertedRowCount: number;
}

export interface IRailStatementStore {
    persistPull(
        input: PersistRailStatementInput
    ): Effect.Effect<PersistRailStatementResult, DatabaseError>;
}

export class RailStatementStore extends Context.Tag('RailStatementStore')<
    RailStatementStore,
    IRailStatementStore
>() {}
