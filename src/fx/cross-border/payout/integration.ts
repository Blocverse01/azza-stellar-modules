import env from '@/constants/env';
import { connectionConfig } from '@/background-processing/redis-connection-config';
import { WhatsAppBusinessConfig } from '@/fx/fiat-payout/provider-confirmation/WebhookOrchestrationService';
import { TimeoutHandlingLayer } from '@/fx/fiat-payout/timeout-handling/integration';
import { LogtailLoggerLayer } from '@/resources/logger/AppLogger';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { UnifiedFiatPayoutIdempotencyServiceLive } from '@/fx/fiat-payout/idempotency/unified-integration';
import { LifecycleLayer } from '@/fx/fiat-payout/lifecycle/integration';
import {
    PollingQueueLayer,
    ProviderConfirmationLayer,
    StatusPollingLayer,
    WebhookOrchestrationLayer,
} from '@/fx/fiat-payout/provider-confirmation/integration';
import { ProviderExecutionServiceLayer } from '@/fx/fiat-payout/provider-execution/integration';
import { ProviderManagementServiceLive } from '@/fx/fiat-payout/provider-management/integration';
import { ProviderRegistryServiceLayer } from '@/fx/fiat-payout/provider-registry/integration';
import { ProviderRouterLayerWithDefaults } from '@/fx/fiat-payout/provider-router/integration';
import { StorageLayerWithDefaults } from '@/fx/fiat-payout/storage/integration';
import { TransactionVerificationServiceLayer } from '@/fx/fiat-payout/verification/integration';
import { WhatsAppServiceMainLayer } from '@/fx/messaging/integration';
import { UserService, UserServiceConfig } from '@/fx/shared/UserService';
import userServiceV2 from '@/runtime/user';
import { PollingQueueConfig } from '@/fx/fiat-payout/provider-confirmation/polling-queue';
import { ProviderConfirmationConfig } from '@/fx/fiat-payout/provider-confirmation/ProviderConfirmationService';
import { BellStatusPoller } from '@/fx/fiat-payout/provider-confirmation/status-pollers/BellStatusPoller';
import { SafeHavenStatusPoller } from '@/fx/fiat-payout/provider-confirmation/status-pollers/SafeHavenStatusPoller';
import { BrailsStatusPoller } from '@/fx/fiat-payout/provider-confirmation/status-pollers/BrailsStatusPoller';
import {
    BellStatusPollerLive,
    SafeHavenStatusPollerLive,
    BrailsStatusPollerLive,
} from '@/fx/fiat-payout/provider-confirmation/status-pollers/integration';
import { YellowCardWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/YellowCardWebhookProcessor';
import { PalmPayWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/PalmPayWebhookProcessor';
import { HoneyCoinWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/HoneyCoinWebhookProcessor';
import { MantecaWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/MantecaWebhookProcessor';
import { RedbillerWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/RedbillerWebhookProcessor';
import { PaydWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/PaydWebhookProcessor';
import { SafeHavenWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/SafeHavenWebhookProcessor';
import { BrailsWebhookProcessor } from '@/fx/fiat-payout/provider-confirmation/webhook-processors/BrailsWebhookProcessor';
import {
    YellowCardWebhookProcessorLayer,
    PalmPayWebhookProcessorLayer,
    HoneyCoinWebhookProcessorLayer,
    MantecaWebhookProcessorLayer,
    RedbillerWebhookProcessorLayer,
    PaydWebhookProcessorLayer,
    SafeHavenWebhookProcessorLayer,
    BrailsWebhookProcessorLayer,
} from '@/fx/fiat-payout/provider-confirmation/webhook-processors/integration';
import { BrailsConfigLive, BrailsPayoutServiceLive } from '@/fx/brails/integration';
import { BrailsReconcilerService } from '@/fx/brails/BrailsReconcilerService';
import { PalmPaySignatureService } from '@/fx/palmpay/services/PalmPaySignatureService';
import { PaydPayoutServiceLive } from '@/fx/payd/integration';
import { RedbillerPayoutServiceLive } from '@/fx/redbiller/integration';
import { SafeHavenPayoutServiceLive } from '@/fx/safehaven/integration';
import { YellowCardConfigLive, YellowCardPayoutServiceLive } from '@/fx/yellowcard/integration';
import { PalmPayConfigLive } from '@/fx/palmpay/integration';
import { HoneyCoinConfigLive } from '@/fx/honeycoin/integration';
import { MantecaConfigLayerLive } from '@/fx/manteca/integration';
import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';
import { ManualPayoutConfirmationService } from '@/fx/fiat-payout/provider-confirmation/ManualPayoutConfirmationService';
import { CrossBorderPayoutTransactionManager } from './CrossBorderPayoutTransactionManager';
import { CrossBorderTransactionLifecycleConfigLive } from './lifecycle-config';

// =============================================================================
// SHARED CONFIGS
// =============================================================================

const UserServiceConfigLive = Layer.succeed(UserServiceConfig, {
    userService: userServiceV2,
});

const WhatsAppBusinessConfigLive = Layer.succeed(WhatsAppBusinessConfig, {
    businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
});

// Inlined to avoid importing from @/fx/fiat-payout/integration, which would
// trigger that module's top-level initialisation (including TransactionLifecycleConfigLive)
// before addCashbackJobToQueue is ready, causing a "Cannot access before initialisation" error.
const ProviderConfirmationConfigLive = Layer.effect(
    ProviderConfirmationConfig,
    Effect.gen(function* () {
        const bellPoller = yield* BellStatusPoller;
        const safeHavenPoller = yield* SafeHavenStatusPoller;
        const brailsPoller = yield* BrailsStatusPoller;
        const yellowCardWebhookProcessor = yield* YellowCardWebhookProcessor;
        const palmPayWebhookProcessor = yield* PalmPayWebhookProcessor;
        const honeyCoinWebhookProcessor = yield* HoneyCoinWebhookProcessor;
        const mantecaWebhookProcessor = yield* MantecaWebhookProcessor;
        const redbillerWebhookProcessor = yield* RedbillerWebhookProcessor;
        const paydWebhookProcessor = yield* PaydWebhookProcessor;
        const safeHavenWebhookProcessor = yield* SafeHavenWebhookProcessor;
        const brailsWebhookProcessor = yield* BrailsWebhookProcessor;

        return {
            webhookProcessors: {
                [PaymentProcessorId.YELLOWCARD_NGN]: yellowCardWebhookProcessor,
                [PaymentProcessorId.YELLOWCARD_ZAR]: yellowCardWebhookProcessor,
                [PaymentProcessorId.PALMPAY]: palmPayWebhookProcessor,
                [PaymentProcessorId.HONEYCOIN_KES]: honeyCoinWebhookProcessor,
                [PaymentProcessorId.HONEYCOIN_GHS]: honeyCoinWebhookProcessor,
                [PaymentProcessorId.HONEYCOIN_RWF]: honeyCoinWebhookProcessor,
                [PaymentProcessorId.HONEYCOIN_UGX]: honeyCoinWebhookProcessor,
                [PaymentProcessorId.HONEYCOIN_XOF]: honeyCoinWebhookProcessor,
                [PaymentProcessorId.BRAILS_KES]: brailsWebhookProcessor,
                [PaymentProcessorId.BRAILS_UGX]: brailsWebhookProcessor,
                [PaymentProcessorId.BRAILS_RWF]: brailsWebhookProcessor,
                [PaymentProcessorId.BRAILS_ZAR]: brailsWebhookProcessor,
                [PaymentProcessorId.BRAILS_GHS]: brailsWebhookProcessor,
                [PaymentProcessorId.MANTECA_ARS]: mantecaWebhookProcessor,
                [PaymentProcessorId.MANTECA_BRL]: mantecaWebhookProcessor,
                [PaymentProcessorId.MANTECA_PEN]: mantecaWebhookProcessor,
                [PaymentProcessorId.MANTECA_BOB]: mantecaWebhookProcessor,
                [PaymentProcessorId.REDBILLER]: redbillerWebhookProcessor,
                [PaymentProcessorId.PAYD_KES]: paydWebhookProcessor,
                [PaymentProcessorId.SAFEHAVEN]: safeHavenWebhookProcessor,
            },
            statusPollers: {
                [PaymentProcessorId.BELL]: bellPoller,
                [PaymentProcessorId.SAFEHAVEN]: safeHavenPoller,
                [PaymentProcessorId.BRAILS_KES]: brailsPoller,
                [PaymentProcessorId.BRAILS_UGX]: brailsPoller,
                [PaymentProcessorId.BRAILS_RWF]: brailsPoller,
                [PaymentProcessorId.BRAILS_ZAR]: brailsPoller,
                [PaymentProcessorId.BRAILS_GHS]: brailsPoller,
            },
        };
    })
).pipe(
    Layer.provide(BellStatusPollerLive),
    Layer.provide(SafeHavenStatusPollerLive),
    Layer.provide(BrailsStatusPollerLive),
    Layer.provide(BrailsWebhookProcessorLayer(BrailsConfigLive)),
    Layer.provide(YellowCardWebhookProcessorLayer(YellowCardConfigLive)),
    Layer.provide(PalmPayWebhookProcessorLayer(PalmPayConfigLive, PalmPaySignatureService.Default)),
    Layer.provide(HoneyCoinWebhookProcessorLayer(HoneyCoinConfigLive)),
    Layer.provide(MantecaWebhookProcessorLayer(MantecaConfigLayerLive)),
    Layer.provide(RedbillerWebhookProcessorLayer(RedbillerPayoutServiceLive)),
    Layer.provide(PaydWebhookProcessorLayer(PaydPayoutServiceLive)),
    Layer.provide(SafeHavenWebhookProcessorLayer(SafeHavenPayoutServiceLive))
);

const PollingQueueConfigLive = Layer.succeed(PollingQueueConfig, {
    redis: connectionConfig,
    queue: {
        defaultJobOptions: { removeOnComplete: 100, removeOnFail: 50 },
        connection: connectionConfig,
    },
    worker: { concurrency: 5 },
    polling: {
        initialDelayMs: 30000,
        maxDelayMs: 300000,
        backoffMultiplier: 1.5,
        maxPollingAttempts: 13,
    },
});

// =============================================================================
// SERVICE LAYERS
// =============================================================================

const TransactionStorageServiceLayer = StorageLayerWithDefaults();
const ProviderRouterServiceLayer = ProviderRouterLayerWithDefaults();
const UserServiceLayer = UserService.Default.pipe(Layer.provide(UserServiceConfigLive));

const TransactionLifecycleServiceLayer = LifecycleLayer(
    CrossBorderTransactionLifecycleConfigLive,
    TransactionStorageServiceLayer,
    UserServiceLayer,
    WhatsAppServiceMainLayer
);

const ProviderConfirmationServiceLayer = ProviderConfirmationLayer(
    ProviderConfirmationConfigLive,
    TransactionLifecycleServiceLayer,
    TransactionStorageServiceLayer
);

const PollingQueueServiceLayer = PollingQueueLayer(PollingQueueConfigLive);

const StatusPollingServiceLayer = StatusPollingLayer(
    WhatsAppBusinessConfigLive,
    TransactionStorageServiceLayer,
    ProviderConfirmationServiceLayer,
    PollingQueueServiceLayer
);

const VerificationServiceLayer = TransactionVerificationServiceLayer(
    TransactionStorageServiceLayer,
    ProviderConfirmationServiceLayer,
    WhatsAppBusinessConfigLive
);

// =============================================================================
// MANAGER LAYER
// =============================================================================

const CrossBorderPayoutTransactionManagerLayer = CrossBorderPayoutTransactionManager.Default.pipe(
    Layer.provide(ProviderRouterServiceLayer),
    Layer.provide(TransactionStorageServiceLayer),
    Layer.provide(ProviderRegistryServiceLayer),
    Layer.provide(ProviderManagementServiceLive),
    Layer.provide(ProviderExecutionServiceLayer),
    Layer.provide(StatusPollingServiceLayer),
    Layer.provide(UnifiedFiatPayoutIdempotencyServiceLive),
    Layer.provide(YellowCardPayoutServiceLive)
);

// =============================================================================
// RUNTIME
// =============================================================================

/**
 * Managed runtime for cross-border fiat payouts.
 *
 * Reuses all standard fiat-payout infrastructure but wires in the CB-specific
 * lifecycle config (no default notifications, CB receipt + status sync hooks).
 * The existing WebhookOrchestrationService routes incoming provider webhooks
 * (e.g. HONEYCOIN_GHS) → ProviderConfirmationService → TransactionLifecycleService
 * → onTransactionComplete / onTransactionFailed hooks.
 */
export const crossBorderPayoutManagerRuntime = ManagedRuntime.make(
    Layer.mergeAll(
        CrossBorderPayoutTransactionManagerLayer,
        TransactionLifecycleServiceLayer,
        StatusPollingServiceLayer,
        ProviderConfirmationServiceLayer,
        ManualPayoutConfirmationService.Default.pipe(
            Layer.provide(TransactionLifecycleServiceLayer),
            Layer.provide(TransactionStorageServiceLayer)
        ),
        TimeoutHandlingLayer(
            TransactionStorageServiceLayer,
            StatusPollingServiceLayer,
            VerificationServiceLayer,
            TransactionLifecycleServiceLayer,
            WhatsAppBusinessConfigLive
        ),
        WebhookOrchestrationLayer(
            WhatsAppBusinessConfigLive,
            TransactionStorageServiceLayer,
            ProviderConfirmationServiceLayer,
            StatusPollingServiceLayer
        ),
        BrailsReconcilerService.Default.pipe(
            Layer.provide(BrailsPayoutServiceLive),
            Layer.provide(ProviderConfirmationServiceLayer),
            Layer.provide(TransactionStorageServiceLayer),
            Layer.provide(WhatsAppBusinessConfigLive)
        ),
        TransactionStorageServiceLayer,
        WhatsAppServiceMainLayer,
        UnifiedFiatPayoutIdempotencyServiceLive,
        LogtailLoggerLayer
    )
);

export const runCrossBorderPayout = <A, E>(effect: Effect.Effect<A, E>) =>
    crossBorderPayoutManagerRuntime.runPromise(effect as Effect.Effect<A, E, never>);
