import { Layer } from 'effect';
import { NuvionPayoutService } from './NuvionPayoutService';
import { NuvionConfig } from './types';
import { HttpClientUndiciProxiedLive } from '@/fx/shared/http/integration';
import env from '@/constants/env';

export const NuvionConfigLive = Layer.succeed(NuvionConfig, {
    baseUrl: env.NUVION_BASE_URL,
    apiKey: env.NUVION_API_KEY,
    entityId: env.NUVION_ENTITY_ID,
    accountId: env.NUVION_ACCOUNT_ID,
    webhookSecret: env.NUVION_WEBHOOK_SECRET,
});

export const NuvionPayoutServiceLive = NuvionPayoutService.Default.pipe(
    Layer.provide(HttpClientUndiciProxiedLive),
    Layer.provide(NuvionConfigLive)
);
