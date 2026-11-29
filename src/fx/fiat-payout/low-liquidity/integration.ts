import { db } from '@/db/drizzle';
import { fiatPayoutTransactions } from '@/db/schema/fiat-payout';
import { auditLogs } from '@/db/schema/admin';
import { honeycoinOfframpSettlementTransaction } from '@/db/schema/honeycoin';
import { cryptoPayoutV2 } from '@/db/schema/crypto';
import { queues } from '@/background-processing/queues';
import { OfframpQueueFlowSchemaV3 } from '@/background-processing/schema';
import { addOfframpRequestToV3Queue } from '@/app/FiatRamp/new-fiat-payout-queue-utils';
import { addCrossBorderPayoutJob } from '@/app/CrossBorder/queue-utils';
import { crossBorderTransactionIdFromMetadata } from '@/fx/cross-border/payout/payout-gate';
import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import MessageGenerators from '@/app/WhatsAppBot/MessageGenerators';
import WhatsAppBotService from '@/app/WhatsAppBot/WhatsAppBotService';
import env from '@/constants/env';
import HoneyCoinService from '@/app/HoneyCoin/HoneyCoinService';
import { CompositeRateService } from '@/app/rates/RateService';
import FiatRampService from '@/app/FiatRamp/FiatRampService';
import { computeHoneycoinRouterBalance } from '@/fx/fiat-payout/provider-registry/honeycoin-balance-check';
import { localFiatBalanceFromHoneyCoinAccount } from '@/app/HoneyCoin/honeycoin-offramp';
import { MANUAL_PAYOUT_CLAIM_TTL_MS } from '@/fx/fiat-payout/provider-confirmation/manual-payout-claim';
import { MANUAL_SETTLER_PHONE_NUMBERS } from '@/fx/fiat-payout/provider-execution/executors/manual/config';
import { HoneyCoinPayoutService } from '@/fx/honeycoin/HoneyCoinPayoutService';
import { HoneyCoinPayoutServiceLive } from '@/fx/honeycoin/integration';
import { BrailsPayoutService } from '@/fx/brails/BrailsPayoutService';
import { BrailsPayoutServiceLive } from '@/fx/brails/integration';
import { isBrailsPaymentProcessor, readBrailsMetadata } from '@/fx/brails/BrailsReconcilerService';
import { brailsRecordId } from '@/fx/brails/fields';
import { listBrailsTransactionRecords } from '@/fx/brails/match';
import { mapBrailsStatus } from '@/fx/brails/status';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { Effect, ManagedRuntime } from 'effect';
import { createHash } from 'node:crypto';
import logger from '@/resources/logger/logtail';
import FeatureFlagService from '@/app/FeatureFlag/FeatureFlagService';
import { nombaReady } from '@/fx/nomba/config';
import {
    DEFAULT_FEATURE_FLAGS,
    DEFAULT_PROVIDER_CONFIGS,
} from '@/fx/fiat-payout/provider-registry/config';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import {
    HONEYCOIN_BALANCE_FIELD,
    LOW_LIQUIDITY_MANUAL_REASON,
    LOW_LIQUIDITY_METADATA_KEY,
    RETRY_LOCKED_METADATA_KEY,
    applyHourlyProviderBalance,
    attemptProvider,
    bumpCover,
    isManualProviderId,
    type AutomaticProviderLimit,
    type ProviderAttempt,
} from './park';
import {
    makeLowLiquidityRetryService,
    type LowLiquidityDeps,
    type PayoutRow,
    type QueueSnapshot,
} from './LowLiquidityRetryService';

const honeyCoinRuntime = ManagedRuntime.make(HoneyCoinPayoutServiceLive);
const brailsRuntime = ManagedRuntime.make(BrailsPayoutServiceLive);
const rateService = new CompositeRateService();

const toRow = (r: typeof fiatPayoutTransactions.$inferSelect): PayoutRow => ({
    id: r.id,
    payoutTransactionId: r.transactionId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    idempotentKey: r.idempotentKey,
    transactionHash: r.transactionHash,
    localAmount: r.localAmount,
    localCurrencySymbol: r.localCurrencySymbol,
    rate: r.rate,
    status: r.status,
    currentProvider: r.currentProvider,
    providerAttempts: (r.providerAttempts ?? []) as ProviderAttempt[],
    metadata: (r.metadata ?? {}) as Record<string, unknown>,
    validatedBy: r.validatedBy ?? null,
    validatedAt: r.validatedAt ?? null,
    paidBy: r.paidBy ?? null,
    blockchainNetwork: r.blockchainNetwork,
    tokenAmount: r.tokenAmount,
    usdAmount: r.usdAmount,
    tokenSymbol: r.tokenSymbol,
    ownerId: r.ownerId,
    fromWalletAddress: r.fromWalletAddress,
    hotWalletAddress: r.hotWalletAddress,
    tokenAddress: r.tokenAddress,
    destination: (r.destination ?? {}) as Record<string, unknown>,
    financials: (r.financials ?? {}) as Record<string, unknown>,
    isAgentTransaction: r.isAgentTransaction,
});

const HONEYCOIN_CURRENCIES = new Set(Object.keys(HONEYCOIN_BALANCE_FIELD));

const liveProviderStatus = (status: unknown) => {
    const s = String(status ?? '').toLowerCase();
    return s !== 'failed' && s !== 'rejected';
};

async function lookupRow(idOrPayoutTransactionId: string): Promise<PayoutRow | null> {
    const [r] = await db
        .select()
        .from(fiatPayoutTransactions)
        .where(
            or(
                eq(fiatPayoutTransactions.id, idOrPayoutTransactionId),
                eq(fiatPayoutTransactions.transactionId, idOrPayoutTransactionId)
            )
        )
        .limit(1);
    return r ? toRow(r) : null;
}

function reconstructJobData(row: PayoutRow): QueueSnapshot | null {
    const wp = row.metadata?.whatsappParams as QueueSnapshot['whatsappParams'] | undefined;
    if (!wp || typeof wp !== 'object') return null;
    const dest = row.destination ?? {};
    const accountType = String(dest.accountType ?? '');
    const beneficiary =
        accountType === 'phone'
            ? {
                  type: 'mobile_money' as const,
                  firstName: String(dest.accountName ?? '').split(' ')[0] || undefined,
                  lastName:
                      String(dest.accountName ?? '')
                          .split(' ')
                          .slice(1)
                          .join(' ') || undefined,
                  mobileNumber: String(dest.accountNumber ?? '') || undefined,
                  mobileProviderName: String(dest.networkName ?? '') || undefined,
              }
            : {
                  type: 'bank' as const,
                  accountName: String(dest.accountName ?? '') || undefined,
                  accountNumber: String(dest.accountNumber ?? '') || undefined,
                  bankName: String(dest.networkName ?? '') || undefined,
                  bankCode: typeof dest.networkId === 'string' ? dest.networkId : undefined,
              };
    const financials = row.financials ?? {};
    const platformRevenue = (financials.platformRevenue ?? {}) as Record<string, unknown>;
    const parsed = OfframpQueueFlowSchemaV3.safeParse({
        txHash: row.transactionHash.split('_retry')[0],
        beneficiary,
        country: {
            code: String(dest.country ?? ''),
            currencyCode: row.localCurrencySymbol,
        },
        localAmount: row.localAmount,
        chainName: row.blockchainNetwork ?? '',
        tokenName: row.tokenSymbol ?? '',
        userWalletAddress: row.fromWalletAddress ?? '',
        hotWalletAddress: row.hotWalletAddress ?? '',
        usdAmount: row.usdAmount ?? 0,
        tokenAddress: row.tokenAddress ?? '',
        userId: row.ownerId ?? '',
        platformFeePercentage: Number(platformRevenue.platformFeePercentage ?? 0),
        conversionRate: row.rate,
        transactionFeeUsd: Number(platformRevenue.platformFeeUsd ?? 0),
        tokenAmountDebited: row.tokenAmount ?? 0,
        isAgentTransaction: row.isAgentTransaction ?? false,
        whatsappParams: wp,
        ngnVasSettlementId: row.metadata?.ngnVasSettlementId ?? undefined,
        transactionType: row.metadata?.transactionType ?? undefined,
        allowZeroFees: false,
    });
    return parsed.success ? parsed.data : null;
}

function jobIdForTxHash(txHash: string): string {
    const h = createHash('sha256').update(txHash).digest('hex');
    return `fiat-payout-${h.slice(0, 16)}${h.slice(-8)}`;
}

async function honeyCoinLookupByReference(ref: string) {
    return honeyCoinRuntime.runPromise(
        Effect.gen(function* () {
            const svc = yield* HoneyCoinPayoutService;
            return yield* svc.listTransactions({ externalReference: ref, limit: 20 });
        })
    );
}

export const lowLiquidityDeps: LowLiquidityDeps = {
    getRow: lookupRow,
    async listParked(currency) {
        const rows = await db
            .select()
            .from(fiatPayoutTransactions)
            .where(
                and(
                    inArray(fiatPayoutTransactions.status, ['pending', 'processing']),
                    eq(fiatPayoutTransactions.localCurrencySymbol, currency),
                    isNull(fiatPayoutTransactions.paidBy),
                    sql`(${fiatPayoutTransactions.metadata}::jsonb)->>'manual_reason' = ${LOW_LIQUIDITY_MANUAL_REASON}`,
                    sql`coalesce((${fiatPayoutTransactions.metadata}::jsonb)->>'retryLocked','false') <> 'true'`,
                    sql`coalesce((${fiatPayoutTransactions.metadata}::jsonb)->'lowLiquidity'->>'retryPending','false') <> 'true'`,
                    or(
                        eq(fiatPayoutTransactions.currentProvider, 'mp'),
                        sql`${fiatPayoutTransactions.currentProvider} ilike 'manual%'`
                    )
                )
            )
            .orderBy(fiatPayoutTransactions.createdAt)
            .limit(200);
        return rows.map(toRow);
    },
    async mergeMetadata(id, patch) {
        await db
            .update(fiatPayoutTransactions)
            .set({
                metadata: sql`(coalesce(${fiatPayoutTransactions.metadata}::jsonb, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)::json`,
            })
            .where(
                or(eq(fiatPayoutTransactions.id, id), eq(fiatPayoutTransactions.transactionId, id))
            );
    },
    async invalidateManual({ id, expectedUpdatedAt, providerAttempts, metadata, claimTtlMs, at }) {
        const ttlSeconds = Math.max(1, Math.floor(claimTtlMs / 1000));
        const updated = await db
            .update(fiatPayoutTransactions)
            .set({
                status: 'failed',
                providerAttempts,
                metadata,
                validatedBy: null,
                validatedAt: null,
                updatedAt: at,
            })
            .where(
                and(
                    eq(fiatPayoutTransactions.id, id),
                    inArray(fiatPayoutTransactions.status, ['pending', 'processing']),
                    eq(fiatPayoutTransactions.updatedAt, expectedUpdatedAt),
                    isNull(fiatPayoutTransactions.paidBy),
                    sql`coalesce((${fiatPayoutTransactions.metadata}::jsonb)->>'retryLocked','false') <> 'true'`,
                    or(
                        isNull(fiatPayoutTransactions.validatedBy),
                        and(
                            eq(fiatPayoutTransactions.status, 'pending'),
                            sql`${fiatPayoutTransactions.validatedAt} < now() - make_interval(secs => ${ttlSeconds})`
                        )
                    )
                )
            )
            .returning({ id: fiatPayoutTransactions.id });
        return updated.length === 1;
    },
    async restorePending({ id, providerAttempts, metadata }) {
        await db
            .update(fiatPayoutTransactions)
            .set({
                status: 'pending',
                providerAttempts,
                metadata,
                updatedAt: new Date().toISOString(),
            })
            .where(
                and(eq(fiatPayoutTransactions.id, id), eq(fiatPayoutTransactions.status, 'failed'))
            );
    },
    async providerPaidCheck(row) {
        for (const a of row.providerAttempts) {
            const p = attemptProvider(a);
            if (isManualProviderId(p)) continue;
            if (liveProviderStatus(a.status)) {
                return `Prior ${p ?? 'unknown'} attempt is "${String(a.status ?? 'unknown')}", not failed. Check the provider before retrying.`;
            }
        }

        if (row.idempotentKey) {
            const [refund] = await db
                .select({ id: cryptoPayoutV2.id })
                .from(cryptoPayoutV2)
                .where(eq(cryptoPayoutV2.triggerTransactionId, row.idempotentKey))
                .limit(1);
            if (refund) {
                return `A crypto refund already exists for this payout (${refund.id}). Refusing to retry.`;
            }
        }

        const refs = [
            row.payoutTransactionId,
            HoneyCoinService.prefixReference(row.payoutTransactionId),
            row.id,
            HoneyCoinService.prefixReference(row.id),
        ].filter((v, i, arr) => v && arr.indexOf(v) === i);

        const conds = refs.map((r) => eq(honeycoinOfframpSettlementTransaction.referenceId, r));
        if (row.idempotentKey) {
            conds.push(eq(honeycoinOfframpSettlementTransaction.idempotentKey, row.idempotentKey));
        }
        const hits = await db
            .select({
                referenceId: honeycoinOfframpSettlementTransaction.referenceId,
                status: honeycoinOfframpSettlementTransaction.processingStatus,
            })
            .from(honeycoinOfframpSettlementTransaction)
            .where(or(...conds))
            .limit(5);
        const live = hits.find((h) => liveProviderStatus(h.status));
        if (live) {
            return `HoneyCoin already has a "${live.status}" settlement under reference ${live.referenceId}. Refusing to retry.`;
        }

        const brailsMeta = readBrailsMetadata({ metadata: row.metadata });
        const brailsId = brailsMeta.brailsTransactionId;
        const brailsRefs = [brailsMeta.brailsReference, brailsMeta.beneficiaryReference].filter(
            (value, index, all): value is string =>
                typeof value === 'string' && Boolean(value.trim()) && all.indexOf(value) === index
        );
        const brailsAttempted =
            isBrailsPaymentProcessor(row.currentProvider) ||
            row.providerAttempts.some((attempt) =>
                isBrailsPaymentProcessor(attemptProvider(attempt))
            );
        if (brailsAttempted && (brailsId || brailsRefs.length > 0)) {
            try {
                if (brailsId) {
                    const byId = await brailsRuntime.runPromise(
                        Effect.gen(function* () {
                            const svc = yield* BrailsPayoutService;
                            return yield* Effect.either(svc.getTransaction(brailsId));
                        })
                    );
                    if (byId._tag === 'Right') {
                        const status = mapBrailsStatus(byId.right.data?.status);
                        if (status !== 'failed') {
                            return `Brails already has a "${byId.right.data?.status ?? 'unknown'}" payout under id ${brailsId}. Refusing to retry.`;
                        }
                    } else {
                        const statusCode = (
                            byId.left.context as { statusCode?: number } | undefined
                        )?.statusCode;
                        if (statusCode !== 404) {
                            return `Could not confirm with Brails that nothing was paid (${byId.left.message}). Refusing to retry.`;
                        }
                    }
                }
                for (const q of brailsRefs) {
                    const listed = await brailsRuntime.runPromise(
                        Effect.gen(function* () {
                            const svc = yield* BrailsPayoutService;
                            return yield* svc.listTransactions({ q, limit: 20 });
                        })
                    );
                    const match = listBrailsTransactionRecords(listed.data).find(
                        (record) =>
                            record.reference === q ||
                            brailsRecordId(record) === q ||
                            (brailsId != null && brailsRecordId(record) === brailsId)
                    );
                    if (!match) continue;
                    const status = mapBrailsStatus(match.status);
                    if (status !== 'failed') {
                        return `Brails already has a "${match.status ?? 'unknown'}" payout under reference ${q}. Refusing to retry.`;
                    }
                }
            } catch (error) {
                return `Could not confirm with Brails that nothing was paid (${error instanceof Error ? error.message : String(error)}). Refusing to retry.`;
            }
        }

        if (HONEYCOIN_CURRENCIES.has(row.localCurrencySymbol.toUpperCase())) {
            try {
                for (const ref of refs) {
                    const listed = await honeyCoinLookupByReference(ref);
                    const paid = listed.items.find((item) => liveProviderStatus(item.status));
                    if (paid) {
                        return `HoneyCoin lists a "${paid.status}" payout under externalReference ${ref} (${paid.transactionId ?? 'no id'}). Refusing to retry.`;
                    }
                }
            } catch (error) {
                return `Could not confirm with HoneyCoin that nothing was paid (${error instanceof Error ? error.message : String(error)}). Refusing to retry.`;
            }
        }

        return null;
    },
    async getCurrentRate(currency) {
        const c = currency.toUpperCase();
        try {
            if (c === 'NGN') {
                const sell = await FiatRampService.getSellRate('NGN');
                return Number.isFinite(sell) && sell > 0 ? sell : null;
            }
            const rates = await rateService.getRates([c]);
            const hit = rates.find((r) => r.code?.toUpperCase() === c);
            return hit && Number.isFinite(hit.sell) && hit.sell > 0 ? hit.sell : null;
        } catch {
            return null;
        }
    },
    async getJobData(row) {
        const ll = (row.metadata?.[LOW_LIQUIDITY_METADATA_KEY] ?? {}) as Record<string, unknown>;
        const snap = ll.queueSnapshot;
        if (
            snap &&
            typeof snap === 'object' &&
            typeof (snap as QueueSnapshot).txHash === 'string'
        ) {
            const parsed = OfframpQueueFlowSchemaV3.safeParse(snap);
            if (parsed.success) return parsed.data;
        }
        const base = row.transactionHash.split('_retry')[0];
        const candidates = [
            typeof ll.lastRetryTxHash === 'string' ? ll.lastRetryTxHash : null,
            row.transactionHash,
            base,
        ].filter((v, i, arr): v is string => !!v && arr.indexOf(v) === i);
        for (const h of candidates) {
            const job = await queues.fiatPayoutV3.getJob(jobIdForTxHash(h));
            if (job?.data) return job.data as QueueSnapshot;
        }
        return reconstructJobData(row);
    },
    async enqueue(data) {
        const crossBorderTransactionId = crossBorderTransactionIdFromMetadata(data);
        if (crossBorderTransactionId) {
            const job = await addCrossBorderPayoutJob(crossBorderTransactionId, {
                retryKey: data.txHash.includes('_retry') ? data.txHash : undefined,
            });
            return { jobId: String(job.id) };
        }
        const parsed = OfframpQueueFlowSchemaV3.parse(data);
        const job = await addOfframpRequestToV3Queue(parsed);
        return { jobId: String(job.id) };
    },
    async listAutomaticProviders(currency) {
        const ccy = currency.toUpperCase();
        const out: AutomaticProviderLimit[] = [];
        for (const [id, config] of Object.entries(DEFAULT_PROVIDER_CONFIGS)) {
            const providerId = id as PaymentProcessorId;
            if (isManualProviderId(providerId)) continue;
            if (!config.supportedCurrencies.some((supported) => supported.toUpperCase() === ccy)) {
                continue;
            }
            if (providerId === PaymentProcessorId.NOMBA && !nombaReady()) continue;
            const flag = DEFAULT_FEATURE_FLAGS[providerId];
            const enabled = flag ? await FeatureFlagService.isFeatureEnabled(flag) : true;
            if (!enabled) continue;
            out.push({
                id: providerId,
                currencies: config.supportedCurrencies,
                minAmount: config.limits.minAmount ?? 0,
                maxAmount: config.limits.maxAmount,
            });
        }
        return out;
    },
    async audit(e) {
        await db.insert(auditLogs).values({
            eventType: e.action,
            severity: e.severity,
            actorId: e.actor.id,
            actorType: e.actor.type,
            actorRole: e.actor.role ?? null,
            targetResourceId: e.rowId,
            targetResourceType: 'fiat_payout_transaction',
            action: e.action,
            outcome: e.outcome,
            description: e.description,
            metadata: { ...e.metadata, actor: e.actor },
        });
    },
    async alert(message) {
        await sendTechnicalIssueAlert(message, env.WA_PHONE_NUMBER_ID);
    },
    async notifySettlers(_row, message) {
        await Promise.all(
            MANUAL_SETTLER_PHONE_NUMBERS.map((phone) =>
                WhatsAppBotService.sendWhatsappMessage(
                    env.WA_PHONE_NUMBER_ID,
                    MessageGenerators.generateTextMessage(phone, message)
                )
            )
        );
    },
    config: {
        rateTolerance: env.LOW_LIQUIDITY_RETRY_RATE_TOLERANCE,
        quoteTtlMs: env.LOW_LIQUIDITY_RETRY_QUOTE_TTL_MINUTES * 60_000,
        claimTtlMs: MANUAL_PAYOUT_CLAIM_TTL_MS,
        autoRequeueBatch: env.LOW_LIQUIDITY_AUTO_REQUEUE_BATCH,
    },
};

export const lowLiquidityRetryService = makeLowLiquidityRetryService(lowLiquidityDeps);

export async function honeyCoinCoverByCurrency(
    balances: Record<string, number | undefined>
): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const currency of Object.keys(HONEYCOIN_BALANCE_FIELD)) {
        const localFiat = localFiatBalanceFromHoneyCoinAccount(
            {
                balance: Number(balances.balance ?? 0),
                ghsBalance: Number(balances.ghsBalance ?? 0),
                ugxBalance: Number(balances.ugxBalance ?? 0),
                rwfBalance: Number(balances.rwfBalance ?? 0),
                xofBalance: Number(balances.xofBalance ?? 0),
                usdtBalance: Number(balances.usdtBalance ?? 0),
                usdcBalance: Number(balances.usdcBalance ?? 0),
            },
            currency
        );
        const cover = await computeHoneycoinRouterBalance({
            localFiat,
            usdt: Number(balances.usdtBalance ?? 0),
            usdc: Number(balances.usdcBalance ?? 0),
            currency,
        });
        if (Number.isFinite(cover) && cover > 0) out[currency] = cover;
    }
    return out;
}

export async function coverFromHourlyProviders(
    providers: Array<{ name: string; status: string; balance: unknown }>
): Promise<Record<string, number>> {
    const cover: Record<string, number> = {};
    const honeyCoin = providers.find((p) => p.name === 'HoneyCoin' && p.status === 'fulfilled');
    if (honeyCoin && honeyCoin.balance && typeof honeyCoin.balance === 'object') {
        const converted = await honeyCoinCoverByCurrency(
            honeyCoin.balance as Record<string, number | undefined>
        );
        for (const [currency, amount] of Object.entries(converted)) {
            bumpCover(cover, currency, amount);
        }
    }
    for (const provider of providers) {
        applyHourlyProviderBalance(cover, provider);
    }
    return cover;
}

/**
 * Hourly liquidity check / top-up hook. Re-queues covered parked payouts per currency.
 * No-op unless LOW_LIQUIDITY_AUTO_REQUEUE_ENABLED is on (pass force to bypass).
 */
export async function autoRequeueParkedFromHoneyCoinBalances(
    balances: Record<string, number | undefined>,
    source: 'hourly_liquidity' | 'top_up',
    opts: { force?: boolean } = {}
) {
    if (!opts.force && !env.LOW_LIQUIDITY_AUTO_REQUEUE_ENABLED) return [];
    return autoRequeueParkedFromCurrencyBalances(await honeyCoinCoverByCurrency(balances), source, {
        force: true,
    });
}

export async function autoRequeueParkedFromHourlyProviders(
    providers: Array<{ name: string; status: string; balance: unknown }>,
    source: 'hourly_liquidity' | 'top_up',
    opts: { force?: boolean } = {}
) {
    if (!opts.force && !env.LOW_LIQUIDITY_AUTO_REQUEUE_ENABLED) return [];
    return autoRequeueParkedFromCurrencyBalances(
        await coverFromHourlyProviders(providers),
        source,
        {
            force: true,
        }
    );
}

export async function autoRequeueParkedFromCurrencyBalances(
    cover: Record<string, number>,
    source: 'hourly_liquidity' | 'top_up',
    opts: { force?: boolean } = {}
) {
    if (!opts.force && !env.LOW_LIQUIDITY_AUTO_REQUEUE_ENABLED) return [];
    const out = [];
    for (const [currency, availableBalance] of Object.entries(cover)) {
        if (!Number.isFinite(availableBalance) || availableBalance <= 0) continue;
        try {
            out.push(
                ...(await lowLiquidityRetryService.autoRequeueParkedForCurrency({
                    currency,
                    availableBalance,
                    source,
                }))
            );
        } catch (error) {
            void logger.error('Low-liquidity auto re-queue failed', { currency, error });
        }
    }
    return out;
}
