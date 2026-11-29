import { savingsUserMessage } from './user-message';
import Decimal from 'decimal.js';
import type { UserV2Record } from '@/app/User/UserServiceV2';
import type { PhoneNumberParams } from '@/app/WhatsAppBot/WhatsAppBotType';
import MessageGenerators from '@/app/WhatsAppBot/MessageGenerators';
import WhatsAppBotService from '@/app/WhatsAppBot/WhatsAppBotService';
import { getSavingsApy } from '@/fx/savings/domain/SavingsDiscoveryService';
import {
    formatSavingsApy,
    parseSavingsAmount,
    projectSavings,
} from '@/fx/savings/domain/savings-projection';
import { clearSavingsSession, getSavingsSession, setSavingsSession } from './session';
import { getSavingsHistoryLink } from './history-link';
import logger from '@/resources/logger/logtail';

export const SAVINGS_CONTINUE = 'savings-continue';
export const SAVINGS_HELP = 'savings-help';
export const SAVINGS_HISTORY = 'savings-history';
export const SAVINGS_EXIT = 'savings-exit';
type Context = { user: UserV2Record; phoneParams: PhoneNumberParams };
const sendText = (ctx: Context, text: string) =>
    WhatsAppBotService.sendWhatsappMessage(
        ctx.phoneParams.businessPhoneNumberId,
        MessageGenerators.generateTextMessage(ctx.phoneParams.userPhoneNumber, text)
    );

export const sendSavingsHelp = (ctx: Context) =>
    sendText(
        ctx,
        [
            '*How Azza Savings works*',
            '',
            'Save USDC to earn variable yield through the Blend lending protocol on Stellar. Returns are not guaranteed, funds can lose value, and withdrawals depend on available liquidity.',
            '',
            'You can explore earnings without funding your wallet. Supported USDC networks appear in your deposit quote; Azza handles funding on Stellar.',
            '',
            'Fees are charged in USDC. You do not need XLM. Review the fee limit before approving with your PIN in the secure form; never send your PIN in chat.',
            '',
            'SAVINGS — explore savings',
            'SAVE 250 USDC — estimate one year of earnings',
            'SAVINGS RATE — current APY',
            'SAVINGS BALANCE — balance and yield/loss',
            'SAVINGS HISTORY — recent savings activity',
            'WITHDRAW 10 USDC FROM SAVINGS — request a withdrawal',
            'CANCEL — cancel the current savings quote',
            '',
            'You can return to your existing quote to continue before it expires.',
        ].join('\n')
    );

export const sendSavingsHistory = async (ctx: Context) => {
    const url = await getSavingsHistoryLink(ctx.user.id);
    await WhatsAppBotService.sendWhatsappMessage(
        ctx.phoneParams.businessPhoneNumberId,
        MessageGenerators.generateInteractiveCtaUrlButtonMessage({
            recipient: ctx.phoneParams.userPhoneNumber,
            bodyText: `View your Azza Savings history, balance and earnings.\n\nYour private link expires in 15 minutes. Anyone with this link can view your savings history, so keep it private.`,
            ctaText: 'View history',
            ctaUrl: url,
        })
    );
};

export const showSavingsEstimate = async (ctx: Context, rawAmount?: string) => {
    const amount = rawAmount === undefined ? undefined : parseSavingsAmount(rawAmount);
    if (rawAmount !== undefined && !amount) {
        await sendText(
            ctx,
            'Enter a positive USDC amount with up to 7 decimal places, for example 250 USDC. Only USDC is supported.'
        );
        return;
    }
    const apy = await getSavingsApy();
    const current = await getSavingsSession(ctx.user.id);
    if (current?.stage === 'quoted') {
        await sendText(
            ctx,
            'You already have a savings quote. Confirm or cancel it before changing the amount. Send CANCEL to cancel it.'
        );
        return;
    }
    await setSavingsSession(ctx.user.id, {
        stage: 'exploring',
        ...(amount ? { amountUsdc: amount } : {}),
    });
    const projection = amount ? projectSavings(amount, apy) : null;
    const zeroRate = new Decimal(apy).eq(0);
    const zeroRateNotice =
        'The current savings rate is 0%. At this rate, your USDC would earn no yield before fees. The rate may change.';
    const body = projection
        ? [
              `You save: *${projection.amountUsdc} USDC*`,
              `Current APY: ${formatSavingsApy(apy)}`,
              `Estimated earnings over 1 year: ${projection.yieldUsdc} USDC`,
              `Estimated balance after 1 year: ${projection.totalUsdc} USDC`,
              '',
              zeroRate
                  ? zeroRateNotice
                  : 'Estimate assumes today’s rate stays unchanged; before fees. Yield is variable and may change.',
              '',
              'Want to save this amount? Tap Continue or reply YES. You can also enter a new USDC amount, HISTORY, or CANCEL.',
          ]
        : [
              zeroRate
                  ? 'Explore USDC savings and check the current rate before depositing.'
                  : 'Put your USDC to work and earn variable yield while you save.',
              `Current APY: ${formatSavingsApy(apy)}`,
              '',
              ...(zeroRate
                  ? [zeroRateNotice, 'Fees can reduce the amount you get back.', '']
                  : [
                        'Estimated earnings over 1 year, before fees:',
                        ...['50', '100', '1000', '10000'].map(
                            (value) =>
                                `${value} USDC → ${projectSavings(value, apy).yieldUsdc} USDC`
                        ),
                        '',
                        'Estimates assume today’s rate stays unchanged. Returns are not guaranteed.',
                    ]),
              'Reply with an amount, such as 250 USDC. You do not need a funded wallet to calculate earnings.',
          ];
    await WhatsAppBotService.sendWhatsappMessage(
        ctx.phoneParams.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: ctx.phoneParams.userPhoneNumber,
            headerText: projection ? 'Your Azza Savings estimate' : '💰 Welcome to Azza Savings',
            bodyText: body.join('\n'),
            replyButtons: [
                ...(projection ? [{ id: `${SAVINGS_CONTINUE}:${amount}`, title: 'Continue' }] : []),
                { id: SAVINGS_HELP, title: 'How it works' },
                { id: SAVINGS_HISTORY, title: 'History' },
            ],
        })
    );
};

const continueSavings = async (ctx: Context) => {
    const session = await getSavingsSession(ctx.user.id);
    if (session?.stage === 'quoted') {
        const { handleSavingsButtonReply, SAVINGS_CONFIRM_BUTTON_PREFIX } =
            await import('./action-handler');
        await handleSavingsButtonReply({
            ...ctx,
            buttonId: `${SAVINGS_CONFIRM_BUTTON_PREFIX}${session.operationId}`,
        });
    } else if (session?.stage === 'exploring' && session.amountUsdc) {
        const { sendSavingsDepositQuote } = await import('./action-handler');
        try {
            await sendSavingsDepositQuote(ctx, session.amountUsdc);
        } catch (error) {
            const insufficient =
                error &&
                typeof error === 'object' &&
                '_tag' in error &&
                error._tag === 'SavingsUnavailableError' &&
                'message' in error &&
                /(?:No supported USDC balance can cover|USDC balance cannot cover)/.test(
                    String(error.message)
                );
            if (!insufficient) throw error;
            await sendText(
                ctx,
                [
                    `To save ${session.amountUsdc} USDC, you need that amount plus fees in one supported USDC wallet.`,
                    '',
                    'I could not find a wallet balance that covers this deposit. Add USDC to your Azza wallet, then reply YES to try again, or enter a smaller USDC amount.',
                    'Your estimate is still available. No deposit was submitted.',
                ].join('\n')
            );
        }
    } else {
        await sendText(
            ctx,
            'Your estimate expired or has no amount. Send SAVINGS or enter a new amount with SAVE 250 USDC.'
        );
    }
};

export const handleSavingsJourneyButton = async (ctx: Context & { buttonId: string }) => {
    const continueAmount = ctx.buttonId.startsWith(`${SAVINGS_CONTINUE}:`)
        ? ctx.buttonId.slice(SAVINGS_CONTINUE.length + 1)
        : null;
    if (!continueAmount && ![SAVINGS_HELP, SAVINGS_HISTORY, SAVINGS_EXIT].includes(ctx.buttonId))
        return false;
    await safely(ctx, async () => {
        if (continueAmount) {
            const session = await getSavingsSession(ctx.user.id);
            if (session?.stage !== 'exploring' || session.amountUsdc !== continueAmount) {
                await sendText(
                    ctx,
                    'This estimate is no longer current. Use your latest savings message or send SAVINGS.'
                );
                return;
            }
            await continueSavings(ctx);
        } else if (ctx.buttonId === SAVINGS_HELP) await sendSavingsHelp(ctx);
        else if (ctx.buttonId === SAVINGS_HISTORY) await sendSavingsHistory(ctx);
        else await cancelJourney(ctx);
    });
    return true;
};

const cancelJourney = async (ctx: Context) => {
    const session = await getSavingsSession(ctx.user.id);
    if (session?.stage === 'quoted') {
        const { handleSavingsButtonReply, SAVINGS_CANCEL_BUTTON_PREFIX } =
            await import('./action-handler');
        await handleSavingsButtonReply({
            ...ctx,
            buttonId: `${SAVINGS_CANCEL_BUTTON_PREFIX}${session.operationId}`,
        });
    } else {
        await clearSavingsSession(ctx.user.id);
        await sendText(ctx, 'Savings estimate cancelled. No deposit was submitted.');
    }
};

const safely = async (ctx: Context, action: () => Promise<unknown>) => {
    try {
        await action();
    } catch (error) {
        void logger.error('Azza Savings journey failed', { userId: ctx.user.id, error });
        const safe =
            error &&
            typeof error === 'object' &&
            '_tag' in error &&
            (error._tag === 'SavingsUnavailableError' || error._tag === 'SavingsInvariantError') &&
            'message' in error;
        await sendText(
            ctx,
            safe
                ? savingsUserMessage(String(error.message)).replace(
                      /Blend savings/g,
                      'Azza Savings'
                  )
                : 'Unable to load savings right now. Please try again shortly.'
        );
    }
};

export const handleSavingsJourneyText = async (
    ctx: Context & { text: string }
): Promise<boolean> => {
    const text = ctx.text.trim().replace(/^\//, '');
    const session = await getSavingsSession(ctx.user.id);
    // A new wallet/payment request exits conversational savings state so later
    // amounts and YES replies cannot be consumed as savings deposit input.
    if (
        /^(?:withdraw|send|transfer|pay|sell|buy|swap|deposit)\b/i.test(text) &&
        !/\b(?:savings|blend)\b/i.test(text)
    ) {
        if (session) await clearSavingsSession(ctx.user.id);
        return false;
    }
    const start = /^(?:azza\s+)?savings$|^save$/i.test(text);
    const save = text.match(/^save\s+(\$?\s*[\d.,]+(?:\s+\w+)?)$/i);
    const rate = /^(?:savings (?:rate|apy)|(?:rate|apy) (?:of |for )?savings)$/i.test(text);
    const help =
        /^savings (?:help|info)$/i.test(text) ||
        (!!session && /^(?:help|more information|how it works)$/i.test(text));
    const history = /^savings history$/i.test(text) || (!!session && /^history$/i.test(text));
    const yes = !!session && /^(?:yes|continue|confirm)$/i.test(text);
    const cancel = !!session && /^(?:cancel|no)$/i.test(text);
    const amount = session && parseSavingsAmount(text);
    const unsupported =
        /\b(?:USDT|SOL|ETH|BTC|XLM)\b/i.test(text) &&
        (!!save || (!!session && /^\$?\s*[\d.,]+\s+(?:USDT|SOL|ETH|BTC|XLM)$/i.test(text)));
    if (!start && !save && !rate && !help && !history && !yes && !cancel && !amount && !unsupported)
        return false;
    await safely(ctx, async () => {
        if (unsupported)
            await sendText(
                ctx,
                'Azza Savings currently supports USDC only. Enter an amount such as 250 USDC.'
            );
        else if (cancel) await cancelJourney(ctx);
        else if (help) await sendSavingsHelp(ctx);
        else if (history) await sendSavingsHistory(ctx);
        else if (yes) await continueSavings(ctx);
        else if (rate)
            await sendText(
                ctx,
                `Azza Savings current APY: ${formatSavingsApy(await getSavingsApy())}. The rate is variable. Send SAVINGS to estimate earnings.`
            );
        else await showSavingsEstimate(ctx, save ? save[1] : amount || undefined);
    });
    return true;
};
