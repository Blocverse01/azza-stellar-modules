/**
 * Low-liquidity park & retry — pure rules (no DB, no network).
 *
 * When automatic providers are rejected only for balance and the payout falls
 * to a manual settler, tag metadata.manual_reason = 'low_liquidity'. Retry is
 * allowed only if the manual task is unclaimed/unsent (pending, or processing
 * with every live attempt manual), no automatic provider has a live session id,
 * and the rate has not moved against us past tolerance.
 *
 * Manual session ids are voided in the same shape as azza-operations #113;
 * automatic-provider ids are never stripped.
 */
import { isManualPaymentProcessor } from '@/fx/fiat-payout/shared/manual-processor-utils';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';

export const LOW_LIQUIDITY_MANUAL_REASON = 'low_liquidity' as const;
export const MANUAL_REASON_METADATA_KEY = 'manual_reason' as const;
export const LOW_LIQUIDITY_METADATA_KEY = 'lowLiquidity' as const;
export const RETRY_LOCKED_METADATA_KEY = 'retryLocked' as const;

export interface RejectedProviderLike {
    providerId: string;
    reasons: readonly string[];
}

export interface LowLiquidityParkInfo {
    manual_reason: typeof LOW_LIQUIDITY_MANUAL_REASON;
    currency: string;
    requiredAmount: number;
    bestAvailableBalance: number;
    shortfall: number;
    providerIds: string[];
    parkedAt: string;
}

const INSUFFICIENT_BALANCE_RE =
    /^Insufficient balance:\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*<\s*(-?[\d.]+(?:e[-+]?\d+)?)/i;

export function buildExecutionLiquidityFailures(input: {
    lastProviderId: string;
    attemptedProviders: readonly string[];
    localAmount: number;
}): RejectedProviderLike[] | undefined {
    const failures: RejectedProviderLike[] = [];
    const honeyCoinByManual: Partial<Record<string, PaymentProcessorId>> = {
        [PaymentProcessorId.MANUAL_KES]: PaymentProcessorId.HONEYCOIN_KES,
        [PaymentProcessorId.MANUAL_GHS]: PaymentProcessorId.HONEYCOIN_GHS,
    };
    const brailsByManual: Partial<Record<string, PaymentProcessorId>> = {
        [PaymentProcessorId.MANUAL_KES]: PaymentProcessorId.BRAILS_KES,
        [PaymentProcessorId.MANUAL_GHS]: PaymentProcessorId.BRAILS_GHS,
    };

    const honeyCoinId = honeyCoinByManual[input.lastProviderId];
    if (honeyCoinId && input.attemptedProviders.includes(honeyCoinId)) {
        failures.push({
            providerId: honeyCoinId,
            // Parseable by detectLowLiquidity (`Insufficient balance: X < Y`).
            reasons: [`Insufficient balance: 0 < ${input.localAmount}`],
        });
    }
    const brailsId = brailsByManual[input.lastProviderId];
    if (brailsId && input.attemptedProviders.includes(brailsId)) {
        failures.push({
            providerId: brailsId,
            reasons: [`Insufficient balance: 0 < ${input.localAmount}`],
        });
    }
    if (
        input.lastProviderId === PaymentProcessorId.MANUAL_GBP &&
        input.attemptedProviders.includes(PaymentProcessorId.NUVION_GBP)
    ) {
        failures.push({
            providerId: PaymentProcessorId.NUVION_GBP,
            reasons: [`Insufficient balance: 0 < ${input.localAmount}`],
        });
    }
    return failures.length > 0 ? failures : undefined;
}

export function parseInsufficientBalanceReason(
    reason: string
): { balance: number; required: number } | null {
    const m = INSUFFICIENT_BALANCE_RE.exec(reason.trim());
    if (!m) return null;
    const balance = Number(m[1]);
    const required = Number(m[2]);
    if (!Number.isFinite(balance) || !Number.isFinite(required)) return null;
    return { balance, required };
}

export function isManualProviderId(provider?: string | null): boolean {
    if (typeof provider !== 'string') return false;
    const trimmed = provider.trim();
    if (!trimmed) return false;
    if (isManualPaymentProcessor(trimmed as PaymentProcessorId)) return true;
    return /^manual([_-]|$)/i.test(trimmed) || trimmed.toLowerCase() === 'mp';
}

/**
 * At least one automatic provider was rejected *only* for balance (so with
 * enough float it would have been capable). Extra reasons (limits, circuit
 * breaker) disqualify that provider from counting as a liquidity park.
 */
export function detectLowLiquidity(args: {
    rejectedProviders: readonly RejectedProviderLike[] | undefined;
    currency: string;
    amount: number;
    now?: Date;
    /** Execution-time liquidity fallback (e.g. Nuvion GBP float) that never went through routing reject. */
    executionLiquidityFailures?: readonly RejectedProviderLike[];
}): LowLiquidityParkInfo | null {
    const balanceOnly: { providerId: string; balance: number }[] = [];
    const consider = [
        ...(args.rejectedProviders ?? []),
        ...(args.executionLiquidityFailures ?? []),
    ];
    for (const rp of consider) {
        if (isManualProviderId(rp.providerId)) continue;
        if (!rp.reasons.length) continue;
        const parsed = rp.reasons.map(parseInsufficientBalanceReason);
        if (parsed.every((p) => p !== null)) {
            balanceOnly.push({ providerId: rp.providerId, balance: parsed[0]!.balance });
        }
    }
    if (balanceOnly.length === 0) return null;
    const bestAvailableBalance = Math.max(...balanceOnly.map((b) => b.balance));
    const shortfall = round2(Math.max(0, args.amount - bestAvailableBalance));
    return {
        manual_reason: LOW_LIQUIDITY_MANUAL_REASON,
        currency: args.currency.toUpperCase(),
        requiredAmount: round2(args.amount),
        bestAvailableBalance: round2(bestAvailableBalance),
        shortfall,
        providerIds: balanceOnly.map((b) => b.providerId),
        parkedAt: (args.now ?? new Date()).toISOString(),
    };
}

export function round2(n: number): number {
    return Math.round(n * 100) / 100;
}

export type ProviderAttempt = Record<string, unknown>;

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

export function attemptProvider(a: ProviderAttempt): string | null {
    if (nonEmpty(a.provider)) return a.provider.trim();
    if (nonEmpty(a.providerId)) return a.providerId.trim();
    if (nonEmpty(a.providerName)) return a.providerName.trim();
    return null;
}

/** Same fields UnifiedFiatPayoutIdempotencyService.extractProviderSessionId reads. */
export function liveSessionId(a: ProviderAttempt): string | null {
    if (nonEmpty(a.providerTransactionId)) return a.providerTransactionId.trim();
    const raw = (a.providerResponse ?? a.rawResponse) as Record<string, unknown> | undefined;
    if (!raw) return null;
    if (nonEmpty(raw.sessionId)) return raw.sessionId.trim();
    if (nonEmpty(raw.orderNo)) return raw.orderNo.trim();
    return null;
}

export function isSuccessfulAttemptStatus(status: unknown): boolean {
    const s = String(status ?? '').toLowerCase();
    return s === 'complete' || s === 'completed' || s === 'success';
}

export function isFailedAttemptStatus(status: unknown): boolean {
    const s = String(status ?? '').toLowerCase();
    return s === 'failed' || s === 'rejected';
}

/** Live = not failed/rejected. Processing NGN mp is retryable only when every live attempt is manual. */
export function liveAttemptsAreOnlyManual(attempts: readonly ProviderAttempt[]): boolean {
    return attempts
        .filter((a) => !isFailedAttemptStatus(a.status))
        .every((a) => isManualProviderId(attemptProvider(a)));
}

/** Same rewrite as Ops #113 `voidProviderAttempts`: only live manual ids. */
export function voidManualAttempts(
    attempts: readonly ProviderAttempt[],
    opts: { voidedReason: string; voidedBy: string; voidedAt: string }
): ProviderAttempt[] {
    return attempts.map((attempt) => {
        const liveId = liveSessionId(attempt);
        if (!liveId || !isManualProviderId(attemptProvider(attempt))) return attempt;
        const next: ProviderAttempt = { ...attempt };
        next.voidedProviderTransactionId = liveId;
        delete next.providerTransactionId;
        const raw = (next.providerResponse ?? next.rawResponse) as
            | Record<string, unknown>
            | undefined;
        if (raw && typeof raw === 'object') {
            const cleaned = { ...raw };
            delete cleaned.sessionId;
            delete cleaned.orderNo;
            if (next.providerResponse) next.providerResponse = cleaned;
            if (next.rawResponse) next.rawResponse = cleaned;
        }
        next.status = 'failed';
        next.voidedReason = opts.voidedReason;
        next.voidedBy = opts.voidedBy;
        next.voidedAt = opts.voidedAt;
        return next;
    });
}

export interface RetryCandidateRow {
    status: string;
    currentProvider: string | null;
    providerAttempts: readonly ProviderAttempt[];
    metadata: Record<string, unknown>;
    validatedBy: string | null;
    validatedAt: string | null;
    paidBy: string | null;
}

export type RetryRefusal =
    | 'not_manual'
    | 'not_low_liquidity'
    | 'not_pending'
    | 'claimed_by_settler'
    | 'already_paid'
    | 'successful_attempt'
    | 'live_non_manual_attempt'
    | 'retry_locked'
    | 'amount_exceeds_auto_caps';

export const AMOUNT_EXCEEDS_AUTO_CAPS_MESSAGE =
    "Amount exceeds every automatic provider's per-transaction cap — pay manually";

export const RETRY_REFUSAL_MESSAGES: Record<RetryRefusal, string> = {
    not_manual: 'Payout is not on a manual provider; nothing to cancel.',
    not_low_liquidity:
        'Payout was not parked for low liquidity. Pass allowAnyManualReason with an explicit confirm to retry it anyway.',
    not_pending:
        'Manual payout is no longer pending (a settler acknowledged it, an automatic provider is still live, or it already moved on). Refusing to retry.',
    claimed_by_settler:
        'A settler holds a live validation claim on this payout. Refusing to retry so it cannot be paid twice.',
    already_paid: 'A settler already marked this payout paid. Refusing to retry.',
    successful_attempt: 'An attempt on this payout is already complete. Refusing to retry.',
    live_non_manual_attempt:
        'An automatic provider (HoneyCoin, SafeHaven, PalmPay, …) has a live id on this payout. Refusing to retry; check that provider first.',
    retry_locked:
        'This payout is already being retried through the automatic queue. Refusing a second retry.',
    amount_exceeds_auto_caps: AMOUNT_EXCEEDS_AUTO_CAPS_MESSAGE,
};

export interface AutomaticProviderLimit {
    id: string;
    currencies: readonly string[];
    minAmount?: number;
    maxAmount: number;
}

export function automaticProviderCoversAmount(
    provider: AutomaticProviderLimit,
    amount: number,
    currency: string
): boolean {
    if (!Number.isFinite(amount) || amount <= 0) return false;
    const ccy = currency.toUpperCase();
    if (!provider.currencies.some((c) => c.toUpperCase() === ccy)) return false;
    const min = provider.minAmount ?? 0;
    if (amount < min) return false;
    return amount <= provider.maxAmount;
}

export function anyAutomaticProviderCoversAmount(
    providers: readonly AutomaticProviderLimit[],
    amount: number,
    currency: string
): boolean {
    return providers.some((provider) => automaticProviderCoversAmount(provider, amount, currency));
}

export function isRetryJobPending(metadata: Record<string, unknown> | null | undefined): boolean {
    if (!metadata) return false;
    if (metadata[RETRY_LOCKED_METADATA_KEY] === true) return true;
    const ll = metadata[LOW_LIQUIDITY_METADATA_KEY];
    return Boolean(
        ll && typeof ll === 'object' && (ll as Record<string, unknown>).retryPending === true
    );
}

/** A retry lock never outlives its retry job. */
export function shouldReleaseRetryLock(args: {
    status: string;
    currentProvider?: string | null;
}): boolean {
    const status = String(args.status).toLowerCase();
    if (
        status === 'failed' ||
        status === 'complete' ||
        status === 'completed' ||
        status === 'success'
    ) {
        return true;
    }
    return (
        (status === 'pending' || status === 'processing') &&
        isManualProviderId(args.currentProvider)
    );
}

/**
 * Same unclaimed/unsent semantics as manual-payout-claim.ts: a claim older
 * than claimTtlMs (never acknowledged) is treated as expired. Processing is
 * allowed only when every live attempt is manual (`mp` / `manual_*`).
 */
export function evaluateRetryEligibility(
    row: RetryCandidateRow,
    opts: {
        allowAnyManualReason?: boolean;
        confirmNoMoneySent?: boolean;
        claimTtlMs: number;
        now?: Date;
    }
): RetryRefusal | null {
    const attempts = row.providerAttempts ?? [];
    const manualCurrent = isManualProviderId(row.currentProvider);
    const anyManualAttempt = attempts.some((a) => isManualProviderId(attemptProvider(a)));
    if (!manualCurrent && !anyManualAttempt) return 'not_manual';
    if (row.metadata?.[MANUAL_REASON_METADATA_KEY] !== LOW_LIQUIDITY_MANUAL_REASON) {
        if (!opts.allowAnyManualReason || !opts.confirmNoMoneySent) {
            return 'not_low_liquidity';
        }
    }
    if (row.paidBy) return 'already_paid';
    if (attempts.some((a) => isSuccessfulAttemptStatus(a.status))) return 'successful_attempt';
    if (attempts.some((a) => liveSessionId(a) && !isManualProviderId(attemptProvider(a)))) {
        return 'live_non_manual_attempt';
    }
    const status = String(row.status).toLowerCase();
    // NGN `mp` sits in processing after ManualExecutor returns submitted — not a settler ack.
    // Only allow that when every live attempt is manual; any live automatic attempt stays refused.
    if (status === 'processing') {
        if (!liveAttemptsAreOnlyManual(attempts)) return 'not_pending';
    } else if (status !== 'pending') {
        return 'not_pending';
    }
    if (isRetryJobPending(row.metadata)) return 'retry_locked';
    if (row.validatedBy) {
        const at = row.validatedAt ? new Date(row.validatedAt).getTime() : NaN;
        const now = (opts.now ?? new Date()).getTime();
        // processing + validatedBy is a settler acknowledge, not an expired Validate-only claim.
        if (status === 'processing' || !Number.isFinite(at) || now - at < opts.claimTtlMs) {
            return 'claimed_by_settler';
        }
    }
    return null;
}

export type RateCheck =
    | { ok: true; requoted: boolean; quotedRate: number; currentRate: number; adverseMove: number }
    | {
          ok: false;
          reason: 'rate_moved' | 'requote_unavailable';
          quotedRate: number;
          currentRate: number | null;
          adverseMove: number | null;
      };

/**
 * Rates are local-per-USD. A *lower* current rate means each USD buys fewer
 * local units, so paying the fixed local amount costs us more — that's adverse.
 * Favourable moves never block.
 */
export function checkRateMove(args: {
    quotedRate: number;
    quotedAt: string | Date;
    now?: Date;
    quoteTtlMs: number;
    tolerance: number;
    currentRate: number | null;
}): RateCheck {
    const now = (args.now ?? new Date()).getTime();
    const age = now - new Date(args.quotedAt).getTime();
    if (Number.isFinite(age) && age >= 0 && age < args.quoteTtlMs) {
        return {
            ok: true,
            requoted: false,
            quotedRate: args.quotedRate,
            currentRate: args.quotedRate,
            adverseMove: 0,
        };
    }
    if (args.currentRate === null || !Number.isFinite(args.currentRate) || args.currentRate <= 0) {
        return {
            ok: false,
            reason: 'requote_unavailable',
            quotedRate: args.quotedRate,
            currentRate: null,
            adverseMove: null,
        };
    }
    const signedMove = (args.currentRate - args.quotedRate) / args.quotedRate;
    const loss = -signedMove;
    if (loss > args.tolerance) {
        return {
            ok: false,
            reason: 'rate_moved',
            quotedRate: args.quotedRate,
            currentRate: args.currentRate,
            adverseMove: loss,
        };
    }
    return {
        ok: true,
        requoted: true,
        quotedRate: args.quotedRate,
        currentRate: args.currentRate,
        adverseMove: Math.max(0, loss),
    };
}

/** `0xabc` → `0xabc_retry_1`; `0xabc_retry_2` → `0xabc_retry_3`. */
export function nextRetryTxHash(txHash: string): string {
    const m = /^(.*)_retry_(\d+)$/.exec(txHash);
    if (m) return `${m[1]}_retry_${Number(m[2]) + 1}`;
    const base = txHash.split('_retry')[0];
    return `${base}_retry_1`;
}

export interface ParkedCandidate {
    id: string;
    createdAt: string;
    localAmount: number;
}

/** Oldest first; take each payout only while the remaining balance covers it. */
export function selectCoveredCandidates<T extends ParkedCandidate>(
    candidates: readonly T[],
    availableBalance: number,
    limit: number
): T[] {
    const sorted = [...candidates].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
    const picked: T[] = [];
    let remaining = availableBalance;
    for (const c of sorted) {
        if (picked.length >= limit) break;
        if (c.localAmount <= remaining) {
            picked.push(c);
            remaining -= c.localAmount;
        }
    }
    return picked;
}

export const HONEYCOIN_BALANCE_FIELD: Record<string, string> = {
    KES: 'balance',
    GHS: 'ghsBalance',
    UGX: 'ugxBalance',
    RWF: 'rwfBalance',
    XOF: 'xofBalance',
};

export const HONEYCOIN_AUTO_REQUEUE_CURRENCIES = Object.keys(HONEYCOIN_BALANCE_FIELD);

export function bumpCover(cover: Record<string, number>, currency: string, amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const ccy = currency.toUpperCase();
    cover[ccy] = Math.max(cover[ccy] ?? 0, amount);
}

/**
 * Hourly NGN rails return a number; Payd returns `{ balance: kes }`. HoneyCoin
 * object balances are converted separately (local + USDT/USDC).
 */
export function applyHourlyProviderBalance(
    cover: Record<string, number>,
    provider: { name: string; status: string; balance: unknown }
): void {
    if (provider.status !== 'fulfilled') return;
    if (typeof provider.balance === 'number') {
        bumpCover(cover, 'NGN', provider.balance);
        return;
    }
    if (provider.name === 'Payd' && provider.balance && typeof provider.balance === 'object') {
        bumpCover(cover, 'KES', Number((provider.balance as { balance?: number }).balance ?? 0));
    }
}
