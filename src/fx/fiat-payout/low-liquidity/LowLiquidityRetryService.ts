import { crossBorderTransactionIdFromMetadata } from '@/fx/cross-border/payout/payout-gate';
import {
    AMOUNT_EXCEEDS_AUTO_CAPS_MESSAGE,
    LOW_LIQUIDITY_MANUAL_REASON,
    LOW_LIQUIDITY_METADATA_KEY,
    MANUAL_REASON_METADATA_KEY,
    RETRY_LOCKED_METADATA_KEY,
    RETRY_REFUSAL_MESSAGES,
    anyAutomaticProviderCoversAmount,
    checkRateMove,
    detectLowLiquidity,
    evaluateRetryEligibility,
    isRetryJobPending,
    nextRetryTxHash,
    round2,
    selectCoveredCandidates,
    voidManualAttempts,
    type AutomaticProviderLimit,
    type LowLiquidityParkInfo,
    type ProviderAttempt,
    type RateCheck,
    type RejectedProviderLike,
    type RetryCandidateRow,
    type RetryRefusal,
} from './park';

export interface PayoutRow extends RetryCandidateRow {
    /** Drizzle PK (`fiat_payout_transactions.id`). Ops #115 sends this. */
    id: string;
    /** Business id (`azza-p-v3-…`). HoneyCoin externalReference. */
    payoutTransactionId: string;
    createdAt: string;
    updatedAt: string;
    idempotentKey: string | null;
    transactionHash: string;
    localAmount: number;
    localCurrencySymbol: string;
    rate: number;
    blockchainNetwork?: string;
    tokenAmount?: number;
    usdAmount?: number;
    tokenSymbol?: string;
    ownerId?: string;
    fromWalletAddress?: string;
    hotWalletAddress?: string;
    tokenAddress?: string;
    destination?: Record<string, unknown>;
    financials?: Record<string, unknown>;
    isAgentTransaction?: boolean;
}

export interface RetryActor {
    id: string;
    type: 'operator' | 'system';
    role?: string | null;
    email?: string | null;
    name?: string | null;
}

export interface QueueSnapshot {
    txHash: string;
    [key: string]: unknown;
}

export interface LowLiquidityDeps {
    getRow(idOrPayoutTransactionId: string): Promise<PayoutRow | null>;
    listParked(currency: string): Promise<PayoutRow[]>;
    mergeMetadata(id: string, patch: Record<string, unknown>): Promise<void>;
    /**
     * Atomic pending|processing → failed. WHERE status in ('pending','processing')
     * AND paid_by IS NULL AND updated_at = expectedUpdatedAt
     * AND (validated_by IS NULL OR (status='pending' AND claim expired))
     * AND retryLocked is not already set. Returns true if exactly 1 row.
     * Processing is for purely-manual live attempts (NGN mp); a settler Validate
     * on a processing row never wins this update.
     */
    invalidateManual(args: {
        id: string;
        expectedUpdatedAt: string;
        providerAttempts: ProviderAttempt[];
        metadata: Record<string, unknown>;
        claimTtlMs: number;
        at: string;
    }): Promise<boolean>;
    restorePending(args: {
        id: string;
        providerAttempts: readonly ProviderAttempt[];
        metadata: Record<string, unknown>;
    }): Promise<void>;
    /** Confirms nothing went out under prior references. Returns a reason if something did. */
    providerPaidCheck(row: PayoutRow): Promise<string | null>;
    getCurrentRate(currency: string): Promise<number | null>;
    getJobData(row: PayoutRow): Promise<QueueSnapshot | null>;
    enqueue(data: QueueSnapshot): Promise<{ jobId: string }>;
    listAutomaticProviders(currency: string): Promise<readonly AutomaticProviderLimit[]>;
    audit(entry: {
        action: string;
        outcome: 'success' | 'refused' | 'failure';
        severity: 'low' | 'medium' | 'high';
        actor: RetryActor;
        rowId: string;
        description: string;
        metadata: Record<string, unknown>;
    }): Promise<void>;
    alert(message: string): Promise<void>;
    notifySettlers?(row: PayoutRow, message: string): Promise<void>;
    config: {
        rateTolerance: number;
        quoteTtlMs: number;
        claimTtlMs: number;
        autoRequeueBatch: number;
    };
    now?: () => Date;
}

export type RetryResult =
    | {
          ok: true;
          rowId: string;
          jobId: string;
          retryTxHash: string;
          retryCount: number;
          rate: RateCheck;
      }
    | {
          ok: false;
          rowId: string;
          code:
              | RetryRefusal
              | 'not_found'
              | 'provider_paid'
              | 'rate_moved'
              | 'requote_unavailable'
              | 'concurrent_update'
              | 'job_not_found'
              | 'enqueue_failed'
              | 'amount_exceeds_auto_caps';
          message: string;
          details?: Record<string, unknown>;
      };

export const lowLiquidityAlerts = {
    parked: (
        row: { id: string; localAmount: number; localCurrencySymbol: string },
        info: LowLiquidityParkInfo
    ) =>
        [
            `🅿️ Payout parked: low liquidity`,
            `Payout ${row.id}: ${row.localAmount} ${row.localCurrencySymbol} sent to manual settlers.`,
            `Best ${info.currency} balance ${info.bestAvailableBalance} (${info.providerIds.join(', ')}); short by ${info.shortfall} ${info.currency}.`,
            `It retries automatically once a top-up covers it, or use "Cancel manual and retry" in Ops.`,
        ].join('\n'),
    retried: (row: PayoutRow, r: Extract<RetryResult, { ok: true }>, actor: RetryActor) =>
        [
            `🔁 Parked payout retried`,
            `Payout ${row.payoutTransactionId}: ${row.localAmount} ${row.localCurrencySymbol}. Manual task cancelled by ${actor.id}.`,
            `Re-queued as ${r.retryTxHash} (retry #${r.retryCount}), job ${r.jobId}.`,
            r.rate.ok && r.rate.requoted
                ? `Re-quoted: ${r.rate.quotedRate} → ${r.rate.currentRate} (adverse ${(r.rate.adverseMove * 100).toFixed(2)}%).`
                : `Quote still fresh at ${row.rate}.`,
        ].join('\n'),
    blocked: (row: PayoutRow, message: string) =>
        [
            `⛔ Parked payout NOT retried`,
            `Payout ${row.payoutTransactionId}: ${row.localAmount} ${row.localCurrencySymbol}.`,
            message,
            `It stays with manual settlers.`,
        ].join('\n'),
    completed: (
        row: { payoutTransactionId: string; localAmount: number; localCurrencySymbol: string },
        provider: string
    ) =>
        [
            `✅ Parked payout completed`,
            `Payout ${row.payoutTransactionId}: ${row.localAmount} ${row.localCurrencySymbol} paid via ${provider} after a low-liquidity retry.`,
        ].join('\n'),
    settlerCancelled: (row: PayoutRow) =>
        `⛔ Payout ${row.payoutTransactionId} (${row.localAmount} ${row.localCurrencySymbol}) was pulled back from manual — liquidity restored, automatic retry queued.\n\nDo NOT pay it.`,
};

function releasedLockPatch(
    metadata: Record<string, unknown>,
    extra: Record<string, unknown> = {}
): Record<string, unknown> {
    const prior = (metadata[LOW_LIQUIDITY_METADATA_KEY] ?? {}) as Record<string, unknown>;
    return {
        [RETRY_LOCKED_METADATA_KEY]: false,
        [LOW_LIQUIDITY_METADATA_KEY]: {
            ...prior,
            retryPending: false,
            ...extra,
        },
    };
}

export function makeLowLiquidityRetryService(deps: LowLiquidityDeps) {
    const now = () => (deps.now ? deps.now() : new Date());

    const markParkedIfLowLiquidity = async (args: {
        transactionId: string;
        rejectedProviders: readonly RejectedProviderLike[] | undefined;
        executionLiquidityFailures?: readonly RejectedProviderLike[];
        currency: string;
        amount: number;
        selectedProviderId: string;
        queueSnapshot?: QueueSnapshot;
    }): Promise<LowLiquidityParkInfo | null> => {
        const info = detectLowLiquidity({
            rejectedProviders: args.rejectedProviders,
            executionLiquidityFailures: args.executionLiquidityFailures,
            currency: args.currency,
            amount: args.amount,
            now: now(),
        });
        if (!info) return null;
        const row = await deps.getRow(args.transactionId);
        const prior = (row?.metadata?.[LOW_LIQUIDITY_METADATA_KEY] ?? {}) as Record<
            string,
            unknown
        >;
        const nextLowLiquidity = {
            ...prior,
            ...info,
            manualProviderId: args.selectedProviderId,
            parkCount: Number(prior.parkCount ?? 0) + 1,
            retryPending: false,
            ...(args.queueSnapshot ? { queueSnapshot: args.queueSnapshot } : {}),
        };
        const targetId = row?.id ?? args.transactionId;
        await deps.mergeMetadata(targetId, {
            [MANUAL_REASON_METADATA_KEY]: LOW_LIQUIDITY_MANUAL_REASON,
            [RETRY_LOCKED_METADATA_KEY]: false,
            [LOW_LIQUIDITY_METADATA_KEY]: nextLowLiquidity,
        });
        await deps.audit({
            action: 'fiat_payout_parked_low_liquidity',
            outcome: 'success',
            severity: 'medium',
            actor: { id: 'system:router', type: 'system' },
            rowId: row?.payoutTransactionId ?? args.transactionId,
            description: `Payout ${args.transactionId} parked on ${args.selectedProviderId}: low liquidity`,
            metadata: { ...info, drizzleId: row?.id ?? null },
        });
        await deps
            .alert(
                lowLiquidityAlerts.parked(
                    {
                        id: row?.payoutTransactionId ?? args.transactionId,
                        localAmount: args.amount,
                        localCurrencySymbol: args.currency,
                    },
                    info
                )
            )
            .catch(() => undefined);
        return info;
    };

    const refuse = async (
        row: PayoutRow,
        actor: RetryActor,
        code: Exclude<RetryResult, { ok: true }>['code'],
        message: string,
        details: Record<string, unknown> = {},
        { alert = true }: { alert?: boolean } = {}
    ): Promise<RetryResult> => {
        await deps.audit({
            action: 'fiat_payout_cancel_manual_retry',
            outcome: 'refused',
            severity: 'medium',
            actor,
            rowId: row.id,
            description: `Refused cancel-manual-and-retry for ${row.payoutTransactionId}: ${code}`,
            metadata: { code, message, payoutTransactionId: row.payoutTransactionId, ...details },
        });
        if (alert)
            await deps.alert(lowLiquidityAlerts.blocked(row, message)).catch(() => undefined);
        return { ok: false, rowId: row.id, code, message, details };
    };

    const cancelManualAndRetry = async (args: {
        transactionId: string;
        actor: RetryActor;
        note?: string;
        allowAnyManualReason?: boolean;
        confirmNoMoneySent?: boolean;
        source: 'ops' | 'hourly_liquidity' | 'top_up' | 'whatsapp';
    }): Promise<RetryResult> => {
        const at = now();
        const row = await deps.getRow(args.transactionId);
        if (!row) {
            return {
                ok: false,
                rowId: args.transactionId,
                code: 'not_found',
                message: 'Fiat payout transaction not found',
            };
        }

        // Ops reads the HTTP error; WhatsApp already replies to the actor — don't also broadcast.
        const alertOnRefuse = args.source === 'ops';
        const refusal = evaluateRetryEligibility(row, {
            allowAnyManualReason: args.allowAnyManualReason,
            confirmNoMoneySent: args.confirmNoMoneySent,
            claimTtlMs: deps.config.claimTtlMs,
            now: at,
        });
        if (refusal) {
            return refuse(
                row,
                args.actor,
                refusal,
                RETRY_REFUSAL_MESSAGES[refusal],
                {},
                { alert: alertOnRefuse }
            );
        }

        const automaticProviders = await deps.listAutomaticProviders(row.localCurrencySymbol);
        if (
            !anyAutomaticProviderCoversAmount(
                automaticProviders,
                row.localAmount,
                row.localCurrencySymbol
            )
        ) {
            return refuse(
                row,
                args.actor,
                'amount_exceeds_auto_caps',
                AMOUNT_EXCEEDS_AUTO_CAPS_MESSAGE,
                {
                    localAmount: row.localAmount,
                    localCurrencySymbol: row.localCurrencySymbol,
                    automaticProviderIds: automaticProviders.map((provider) => provider.id),
                },
                { alert: alertOnRefuse }
            );
        }

        const paidReason = await deps.providerPaidCheck(row);
        if (paidReason) {
            return refuse(
                row,
                args.actor,
                'provider_paid',
                paidReason,
                {},
                { alert: alertOnRefuse }
            );
        }

        const parked = (row.metadata?.[LOW_LIQUIDITY_METADATA_KEY] ?? {}) as Record<
            string,
            unknown
        >;
        const quotedAt =
            (typeof parked.requotedAt === 'string' && parked.requotedAt) || row.createdAt;
        const quotedRate =
            typeof parked.requotedRate === 'number' && parked.requotedRate > 0
                ? parked.requotedRate
                : row.rate;
        const quoteFresh = at.getTime() - new Date(quotedAt).getTime() < deps.config.quoteTtlMs;
        const currentRate = quoteFresh
            ? null
            : await deps.getCurrentRate(row.localCurrencySymbol).catch(() => null);
        const rate = checkRateMove({
            quotedRate,
            quotedAt,
            now: at,
            quoteTtlMs: deps.config.quoteTtlMs,
            tolerance: deps.config.rateTolerance,
            currentRate,
        });
        if (!rate.ok) {
            const message =
                rate.reason === 'rate_moved'
                    ? `Rate moved ${(rate.adverseMove! * 100).toFixed(2)}% against us (quoted ${rate.quotedRate}, now ${rate.currentRate}; tolerance ${(deps.config.rateTolerance * 100).toFixed(2)}%). Not paying at a stale rate.`
                    : `Quote expired and a fresh ${row.localCurrencySymbol} rate could not be fetched. Not paying at a stale rate.`;
            return refuse(
                row,
                args.actor,
                rate.reason,
                message,
                { rate },
                { alert: alertOnRefuse }
            );
        }

        const crossBorderTransactionId = crossBorderTransactionIdFromMetadata(row.metadata);
        const jobData = crossBorderTransactionId
            ? {
                  txHash: row.transactionHash.trim() || row.payoutTransactionId,
                  crossBorderTransactionId,
              }
            : await deps.getJobData(row);
        if (!jobData || typeof jobData.txHash !== 'string') {
            return refuse(
                row,
                args.actor,
                'job_not_found',
                'Could not find the original fiat-payout-v3 job for this payout, so it cannot be re-queued. Nothing was changed.',
                {},
                { alert: alertOnRefuse }
            );
        }

        const retryCount = Number(parked.retryCount ?? 0) + 1;
        const lastTxHash =
            typeof parked.lastRetryTxHash === 'string' ? parked.lastRetryTxHash : jobData.txHash;
        const retryTxHash = nextRetryTxHash(lastTxHash);
        const atIso = at.toISOString();
        const voidedBy = args.actor.id;
        const voidedReason =
            args.note?.trim() ||
            `cancel manual and retry (${args.source}) — ${row.metadata?.[MANUAL_REASON_METADATA_KEY] ?? 'manual'}`;
        const nextAttempts = voidManualAttempts(row.providerAttempts, {
            voidedReason,
            voidedBy,
            voidedAt: atIso,
        });
        const history = Array.isArray(parked.retries) ? (parked.retries as unknown[]) : [];
        const nextLowLiquidity = {
            ...parked,
            retryCount,
            lastRetryTxHash: retryTxHash,
            lastRetryAt: atIso,
            lastRetryBy: voidedBy,
            retryPending: true,
            ...(rate.requoted ? { requotedRate: rate.currentRate, requotedAt: atIso } : {}),
            retries: [
                ...history,
                {
                    at: atIso,
                    by: voidedBy,
                    source: args.source,
                    retryTxHash,
                    quotedRate: rate.quotedRate,
                    currentRate: rate.currentRate,
                    adverseMove: rate.adverseMove,
                    note: args.note ?? null,
                },
            ],
        };
        const nextMetadata = {
            ...row.metadata,
            [RETRY_LOCKED_METADATA_KEY]: true,
            [LOW_LIQUIDITY_METADATA_KEY]: nextLowLiquidity,
        };

        const won = await deps.invalidateManual({
            id: row.id,
            expectedUpdatedAt: row.updatedAt,
            providerAttempts: nextAttempts,
            metadata: nextMetadata,
            claimTtlMs: deps.config.claimTtlMs,
            at: atIso,
        });
        if (!won) {
            return refuse(
                row,
                args.actor,
                'concurrent_update',
                'The payout changed while retrying (a settler may have just claimed it). Nothing was re-queued.',
                {},
                { alert: alertOnRefuse }
            );
        }

        const enqueueData: QueueSnapshot = {
            ...jobData,
            txHash: retryTxHash,
            ...(rate.requoted && rate.currentRate ? { conversionRate: rate.currentRate } : {}),
        };

        let jobId: string;
        try {
            ({ jobId } = await deps.enqueue(enqueueData));
        } catch (error) {
            await deps.restorePending({
                id: row.id,
                providerAttempts: row.providerAttempts,
                metadata: row.metadata,
            });
            return refuse(
                row,
                args.actor,
                'enqueue_failed',
                `Re-queue failed (${error instanceof Error ? error.message : String(error)}); the manual task was restored.`,
                {},
                { alert: alertOnRefuse }
            );
        }

        const result: Extract<RetryResult, { ok: true }> = {
            ok: true,
            rowId: row.id,
            jobId,
            retryTxHash,
            retryCount,
            rate,
        };
        await deps.audit({
            action: 'fiat_payout_cancel_manual_retry',
            outcome: 'success',
            severity: 'high',
            actor: args.actor,
            rowId: row.id,
            description: `Cancelled manual task and re-queued payout ${row.payoutTransactionId} as ${retryTxHash}`,
            metadata: {
                source: args.source,
                note: args.note ?? null,
                allowAnyManualReason: !!args.allowAnyManualReason,
                confirmNoMoneySent: !!args.confirmNoMoneySent,
                manualReason: row.metadata?.[MANUAL_REASON_METADATA_KEY] ?? null,
                payoutTransactionId: row.payoutTransactionId,
                voidedProviderTransactionIds: row.providerAttempts
                    .map((a) => a.providerTransactionId)
                    .filter((v) => typeof v === 'string'),
                jobId,
                retryTxHash,
                retryCount,
                rate,
                actor: args.actor,
                invalidatedAt: atIso,
            },
        });
        await deps
            .alert(lowLiquidityAlerts.retried(row, result, args.actor))
            .catch(() => undefined);
        await deps
            .notifySettlers?.(row, lowLiquidityAlerts.settlerCancelled(row))
            .catch(() => undefined);
        return result;
    };

    const autoRequeueParkedForCurrency = async (args: {
        currency: string;
        availableBalance: number;
        source: 'hourly_liquidity' | 'top_up';
    }): Promise<RetryResult[]> => {
        const parked = await deps.listParked(args.currency.toUpperCase());
        const picked = selectCoveredCandidates(
            parked,
            args.availableBalance,
            deps.config.autoRequeueBatch
        );
        const results: RetryResult[] = [];
        for (const row of picked) {
            results.push(
                await cancelManualAndRetry({
                    transactionId: row.id,
                    actor: { id: `system:${args.source}`, type: 'system' },
                    source: args.source,
                })
            );
        }
        return results;
    };

    const releaseRetryLockIfHeld = async (args: {
        transactionId: string;
        providerId?: string;
    }): Promise<boolean> => {
        const row = await deps.getRow(args.transactionId);
        if (!row || !isRetryJobPending(row.metadata)) return false;
        await deps.mergeMetadata(
            row.id,
            releasedLockPatch(row.metadata, {
                lockReleasedAt: now().toISOString(),
                lockReleasedVia: args.providerId ?? null,
            })
        );
        return true;
    };

    const notifyCompletedIfRetried = async (args: {
        transactionId: string;
        providerId: string;
    }): Promise<boolean> => {
        const row = await deps.getRow(args.transactionId);
        if (!row || !isRetryJobPending(row.metadata)) return false;
        await deps.mergeMetadata(
            row.id,
            releasedLockPatch(row.metadata, {
                completedAt: now().toISOString(),
                completedVia: args.providerId,
            })
        );
        await deps.alert(lowLiquidityAlerts.completed(row, args.providerId)).catch(() => undefined);
        return true;
    };

    return {
        markParkedIfLowLiquidity,
        cancelManualAndRetry,
        autoRequeueParkedForCurrency,
        releaseRetryLockIfHeld,
        notifyCompletedIfRetried,
    };
}

export type LowLiquidityRetryService = ReturnType<typeof makeLowLiquidityRetryService>;

export { round2 };
