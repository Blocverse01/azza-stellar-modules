import { randomUUID } from 'crypto';
import Decimal from 'decimal.js';
import redis from '@/cache/redis';
import env from '@/constants/env';
import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import logger from '@/resources/logger/logtail';
import type { SavingsTreasuryShortage } from '@/fx/savings/shared/errors';

const COOLDOWN_SECONDS = 15 * 60;

/** Best effort: alert delivery must not replace the user's withdrawal error. */
export async function sendSavingsTreasuryShortageAlert(
    input: SavingsTreasuryShortage & { withdrawalId: string }
): Promise<void> {
    // Across all withdrawals on a network, including simultaneous requests.
    const key = `savings:treasury-alert:${env.NODE_ENV}:${env.BLEND_POOL_ID}:${input.network}`;
    const owner = randomUUID();
    let acquired = false;
    try {
        acquired = (await redis.set(key, owner, 'EX', COOLDOWN_SECONDS, 'NX')) === 'OK';
        if (!acquired) return;
        const free = new Decimal(input.balanceUsdc).minus(input.reservedUsdc);
        const shortfall = Decimal.max(0, new Decimal(input.requiredUsdc).minus(free));
        await sendTechnicalIssueAlert(
            [
                '🚨 *Azza Savings treasury low funds*',
                `Network: ${input.network}`,
                `Treasury balance: ${input.balanceUsdc} USDC`,
                `Reserved: ${input.reservedUsdc} USDC`,
                `Unreserved: ${free.toFixed()} USDC`,
                `Required for this withdrawal: ${input.requiredUsdc} USDC`,
                `Funding shortfall: ${shortfall.toFixed()} USDC`,
                `Withdrawal ID: ${input.withdrawalId}`,
                '',
                `Top up the savings-hot-wallet USDC inventory on ${input.network}.`,
                'Withdrawal was not confirmed; user funds remain in savings.',
                'Repeated shortage alerts on this network are suppressed for 15 minutes.',
            ].join('\n'),
            env.WA_PHONE_NUMBER_ID
        );
    } catch (error) {
        void logger.error('Savings treasury shortage alert failed', {
            network: input.network,
            withdrawalId: input.withdrawalId,
            error,
        });
        if (acquired) {
            // Release only our lock so a later attempt can retry alert delivery.
            try {
                await redis.eval(
                    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
                    1,
                    key,
                    owner
                );
            } catch (releaseError) {
                void logger.error('Savings treasury alert cooldown release failed', {
                    releaseError,
                });
            }
        }
    }
}
