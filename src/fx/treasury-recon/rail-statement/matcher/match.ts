import {
    detectDualRail,
    groupTransactionsByNormalizedKey,
} from '@/fx/treasury-recon/dual-rail';
import type { PayoutTransactionForDualRail } from '@/fx/treasury-recon/types';
import {
    SOFT_MATCH_WINDOW_MS,
    amountsEqual,
    isAzzaCompleteStatus,
    isPastTPlusN,
    normalizeDurableKey,
    normalizeMatchToken,
} from './keys';
import { getRailAdapter } from './rails';
import type {
    AzzaPayoutRow,
    ExceptionCandidate,
    MatchLink,
    MatchRunInput,
    MatchRunResult,
    ProviderStatementRow,
} from './types';

function coalesceProviderRows(rows: ProviderStatementRow[]): ProviderStatementRow[] {
    const transfers = rows.filter((row) => row.source === 'transfers' || !!row.sessionId);
    const covered = new Set<string>();
    for (const row of transfers) {
        const session = normalizeMatchToken(row.sessionId);
        const paymentRef = normalizeDurableKey(row.paymentReference);
        if (session) covered.add(`s:${row.rail}:${session}`);
        if (paymentRef) covered.add(`p:${row.rail}:${paymentRef}`);
    }

    const extras = rows.filter((row) => {
        if (transfers.includes(row)) return false;
        const session = normalizeMatchToken(row.sessionId);
        const paymentRef = normalizeDurableKey(row.paymentReference);
        if (session && covered.has(`s:${row.rail}:${session}`)) return false;
        if (paymentRef && covered.has(`p:${row.rail}:${paymentRef}`)) return false;
        return true;
    });

    return [...transfers, ...extras];
}

function link(
    kind: MatchLink['kind'],
    keyUsed: MatchLink['keyUsed'],
    provider: ProviderStatementRow,
    azza: AzzaPayoutRow
): MatchLink {
    return {
        kind,
        keyUsed,
        rail: provider.rail,
        providerRowId: provider.providerRowId,
        providerId: provider.id,
        azzaTransactionId: azza.transactionId,
        sessionId: provider.sessionId,
        paymentReference: provider.paymentReference,
        idempotentKey: azza.idempotentKey,
        amountNative: provider.amountNative,
        currency: provider.currency,
        autoClosed: false,
    };
}

function hardMatch(
    providers: ProviderStatementRow[],
    payouts: AzzaPayoutRow[]
): { matches: MatchLink[]; matchedProviderIds: Set<string>; matchedAzzaIds: Set<string> } {
    const byKey = new Map<string, AzzaPayoutRow[]>();
    const bySession = new Map<string, AzzaPayoutRow[]>();

    for (const payout of payouts) {
        const key = normalizeDurableKey(payout.idempotentKey);
        if (key) {
            const list = byKey.get(key) ?? [];
            list.push(payout);
            byKey.set(key, list);
        }
        for (const session of payout.providerTransactionIds) {
            const token = normalizeMatchToken(session);
            if (!token) continue;
            const list = bySession.get(token) ?? [];
            list.push(payout);
            bySession.set(token, list);
        }
    }

    const matches: MatchLink[] = [];
    const matchedProviderIds = new Set<string>();
    const matchedAzzaIds = new Set<string>();

    for (const provider of providers) {
        const paymentRef = normalizeDurableKey(provider.paymentReference);
        const session = normalizeMatchToken(provider.sessionId);
        const keyHits = paymentRef ? (byKey.get(paymentRef) ?? []) : [];
        if (keyHits.length > 0) {
            for (const azza of keyHits) {
                matches.push(link('hard', 'payment_reference_idempotent_key', provider, azza));
                matchedProviderIds.add(provider.id);
                matchedAzzaIds.add(azza.transactionId);
            }
            continue;
        }
        const sessionHits = session ? (bySession.get(session) ?? []) : [];
        if (sessionHits.length > 0) {
            for (const azza of sessionHits) {
                matches.push(link('hard', 'session_id_provider_transaction_id', provider, azza));
                matchedProviderIds.add(provider.id);
                matchedAzzaIds.add(azza.transactionId);
            }
        }
    }

    return { matches, matchedProviderIds, matchedAzzaIds };
}

function softPropose(providers: ProviderStatementRow[], payouts: AzzaPayoutRow[]): MatchLink[] {
    const proposals: MatchLink[] = [];
    const usedAzza = new Set<string>();

    for (const provider of providers) {
        const account = normalizeMatchToken(provider.creditAccountNumber);
        if (!account || !provider.providerOccurredAt) continue;
        const bank = normalizeMatchToken(provider.destinationInstitutionCode);
        const providerTime = Date.parse(provider.providerOccurredAt);
        if (Number.isNaN(providerTime)) continue;

        const candidates = payouts.filter((azza) => {
            if (usedAzza.has(azza.transactionId)) return false;
            if (!amountsEqual(provider.amountNative, azza.localAmount)) return false;
            if (normalizeMatchToken(azza.destinationAccountNumber) !== account) return false;
            if (bank && azza.destinationBankCode && bank !== azza.destinationBankCode) return false;
            const azzaTime = Date.parse(azza.createdAt);
            if (Number.isNaN(azzaTime)) return false;
            return Math.abs(providerTime - azzaTime) <= SOFT_MATCH_WINDOW_MS;
        });

        if (candidates.length !== 1) continue;
        const azza = candidates[0]!;
        proposals.push(link('soft', 'amount_destination_time', provider, azza));
        usedAzza.add(azza.transactionId);
    }

    return proposals;
}

function toDualRailTx(payout: AzzaPayoutRow): PayoutTransactionForDualRail {
    return {
        transactionId: payout.transactionId,
        idempotentKey: payout.idempotentKey ?? payout.transactionId,
        status: payout.status,
        transactionHash: '',
        usdAmount: payout.usdAmount,
        localAmount: payout.localAmount,
        localCurrencySymbol: payout.localCurrencySymbol,
        providerAttempts: payout.providerTransactionIds.map((sessionId) => ({
            providerId: 'safehaven',
            providerTransactionId: sessionId,
            status: 'completed',
            attemptedAt: new Date(payout.createdAt),
        })),
        createdAt: new Date(payout.createdAt),
    };
}

function dualRailCandidates(
    reconDate: string,
    payouts: AzzaPayoutRow[],
    hardMatches: MatchLink[]
): ExceptionCandidate[] {
    const grouped = groupTransactionsByNormalizedKey(payouts.map(toDualRailTx));
    const fromDetector: ExceptionCandidate[] = [];
    for (const [key, txs] of Array.from(grouped.entries())) {
        const detection = detectDualRail(key, txs);
        if (!detection.detected) continue;
        fromDetector.push({
            type: 'dual_rail_success',
            reconDate,
            rail: hardMatches.find((m) => normalizeDurableKey(m.idempotentKey) === key)?.rail ?? 'safehaven',
            venueId:
                hardMatches.find((m) => normalizeDurableKey(m.idempotentKey) === key)?.rail ?? 'safehaven',
            matchKey: `dual_rail:${key}`,
            amountNative: String(detection.residualUsd),
            amountUsd: String(detection.residualUsd),
            asset: txs[0]?.localCurrencySymbol ?? 'NGN',
            idempotentKey: key,
            providerSessionIds: detection.successfulSessions.map((s) => s.sessionId),
            linkedEventIds: txs.map((tx) => tx.transactionId),
            description: detection.reason,
            metadata: {
                firedAtZeroResidual: true,
                composedWithRailMatcher: true,
            },
        });
    }

    const sessionsByKey = new Map<string, Set<string>>();
    const txsByKey = new Map<string, Set<string>>();
    for (const match of hardMatches) {
        const key = normalizeDurableKey(match.idempotentKey ?? match.paymentReference);
        const session = normalizeMatchToken(match.sessionId);
        if (!key || !session) continue;
        const sessions = sessionsByKey.get(key) ?? new Set<string>();
        sessions.add(session);
        sessionsByKey.set(key, sessions);
        const txs = txsByKey.get(key) ?? new Set<string>();
        txs.add(match.azzaTransactionId);
        txsByKey.set(key, txs);
    }

    const fromHardMatches: ExceptionCandidate[] = [];
    for (const [key, sessions] of Array.from(sessionsByKey.entries())) {
        if (sessions.size < 2) continue;
        if (fromDetector.some((item) => item.idempotentKey === key)) continue;
        fromHardMatches.push({
            type: 'dual_rail_success',
            reconDate,
            rail: hardMatches.find((m) => normalizeDurableKey(m.idempotentKey) === key)?.rail ?? 'safehaven',
            venueId:
                hardMatches.find((m) => normalizeDurableKey(m.idempotentKey) === key)?.rail ?? 'safehaven',
            matchKey: `dual_rail:${key}`,
            amountNative: '0',
            amountUsd: '0',
            asset: 'NGN',
            idempotentKey: key,
            providerSessionIds: Array.from(sessions),
            linkedEventIds: Array.from(txsByKey.get(key) ?? []),
            description: `Dual-rail success: ${sessions.size} distinct provider sessionIds for idempotent_key ${key}`,
            metadata: {
                firedAtZeroResidual: true,
                composedWithRailMatcher: true,
                source: 'hard_match_session_count',
            },
        });
    }

    return [...fromDetector, ...fromHardMatches];
}

function unmatchedProviderCandidates(
    reconDate: string,
    providers: ProviderStatementRow[],
    softByProvider: Map<string, MatchLink>
): ExceptionCandidate[] {
    const candidates: ExceptionCandidate[] = [];
    for (const provider of providers) {
        const adapter = getRailAdapter(provider.rail);
        if (provider.isReversed) continue;
        if (!adapter.isSuccessStatus(provider.status)) continue;
        if (!isPastTPlusN(provider.providerOccurredAt, reconDate, adapter.tPlusNDays)) continue;
        const soft = softByProvider.get(provider.id);
        candidates.push({
            type: 'unmatched_provider_payout',
            reconDate,
            rail: provider.rail,
            venueId: adapter.venueId,
            matchKey: `unmatched_provider:${provider.rail}:${provider.providerRowId}`,
            amountNative: String(provider.amountNative),
            asset: provider.currency,
            idempotentKey: provider.paymentReference ?? undefined,
            providerSessionIds: provider.sessionId ? [provider.sessionId] : [],
            linkedEventIds: [],
            description: `Partner paid; Azza silent — ${provider.rail} ${provider.amountNative} ${provider.currency}`,
            metadata: {
                providerRowId: provider.providerRowId,
                source: provider.source,
                sessionId: provider.sessionId,
                paymentReference: provider.paymentReference,
                softProposal: soft
                    ? {
                          azzaTransactionId: soft.azzaTransactionId,
                          keyUsed: soft.keyUsed,
                          autoClosed: false,
                      }
                    : null,
            },
        });
    }
    return candidates;
}

function unmatchedAzzaCandidates(
    reconDate: string,
    payouts: AzzaPayoutRow[],
    softByAzza: Map<string, MatchLink>,
    fallbackRail: string
): ExceptionCandidate[] {
    const candidates: ExceptionCandidate[] = [];
    for (const payout of payouts) {
        if (!isAzzaCompleteStatus(payout.status)) continue;
        const adapter = getRailAdapter(fallbackRail);
        if (!isPastTPlusN(payout.createdAt, reconDate, adapter.tPlusNDays)) continue;
        const soft = softByAzza.get(payout.transactionId);
        candidates.push({
            type: 'unmatched_azza_payout',
            reconDate,
            rail: fallbackRail,
            venueId: adapter.venueId,
            matchKey: `unmatched_azza:${payout.transactionId}`,
            amountNative: String(payout.localAmount),
            amountUsd: String(payout.usdAmount),
            asset: payout.localCurrencySymbol || 'NGN',
            idempotentKey: payout.idempotentKey ?? undefined,
            providerSessionIds: payout.providerTransactionIds,
            linkedEventIds: [payout.transactionId],
            description: `Azza thinks paid; rail silent — ${payout.transactionId}`,
            metadata: {
                transactionId: payout.transactionId,
                softProposal: soft
                    ? {
                          azzaTransactionId: soft.azzaTransactionId,
                          providerRowId: soft.providerRowId,
                          keyUsed: soft.keyUsed,
                          autoClosed: false,
                      }
                    : null,
            },
        });
    }
    return candidates;
}

/** Hard first. Soft propose only. Unmatched promote past T+1. Compose dual_rail. */
export function matchRailStatements(input: MatchRunInput): MatchRunResult {
    const providers = coalesceProviderRows(input.providerRows);
    const payouts = input.azzaPayouts;
    const hard = hardMatch(providers, payouts);
    const unmatchedProviders = providers.filter((row) => !hard.matchedProviderIds.has(row.id));
    const unmatchedPayouts = payouts.filter((row) => !hard.matchedAzzaIds.has(row.transactionId));
    const softProposals = softPropose(unmatchedProviders, unmatchedPayouts);
    const softByProvider = new Map(softProposals.map((item) => [item.providerId, item]));
    const softByAzza = new Map(softProposals.map((item) => [item.azzaTransactionId, item]));
    const dualRail = dualRailCandidates(input.reconDate, payouts, hard.matches);
    const unmatchedProvider = unmatchedProviderCandidates(
        input.reconDate,
        unmatchedProviders,
        softByProvider
    );
    const railHint = providers[0]?.rail ?? unmatchedProvider[0]?.rail ?? 'safehaven';
    const unmatchedAzza = unmatchedAzzaCandidates(
        input.reconDate,
        unmatchedPayouts,
        softByAzza,
        railHint
    );
    const promotedProviderIds = new Set(
        unmatchedProvider.map((item) => String(item.metadata.providerRowId ?? ''))
    );
    const promotedAzzaIds = new Set(unmatchedAzza.map((item) => item.linkedEventIds[0] ?? ''));

    return {
        reconDate: input.reconDate,
        hardMatches: hard.matches,
        softProposals,
        dualRail,
        unmatchedProvider,
        unmatchedAzza,
        deferred: {
            providerRowIds: unmatchedProviders
                .filter((row) => !promotedProviderIds.has(row.providerRowId))
                .map((row) => row.providerRowId),
            azzaTransactionIds: unmatchedPayouts
                .filter((row) => !promotedAzzaIds.has(row.transactionId))
                .map((row) => row.transactionId),
        },
    };
}
