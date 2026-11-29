import { savingsUserMessage } from './user-message';
import { z } from 'zod';
import Decimal from 'decimal.js';
import type { UserV2Record } from '@/app/User/UserServiceV2';
import MessageGenerators from '@/app/WhatsAppBot/MessageGenerators';
import type { PhoneNumberParams } from '@/app/WhatsAppBot/WhatsAppBotType';
import WhatsAppBotService from '@/app/WhatsAppBot/WhatsAppBotService';
import { showSavingsEstimate, handleSavingsJourneyButton, SAVINGS_HELP } from './journey';
import { setSavingsSession, clearSavingsSession } from './session';
import { formatSavingsApy } from '@/fx/savings/domain/savings-projection';
import logger from '@/resources/logger/logtail';
import { parseUnknownError } from '@/resources/requestHelpers/handleRequestError';
import {
    cancelDeposit,
    cancelWithdrawal,
    confirmWithdrawal,
    getBalance,
    prepareDeposit,
    prepareWithdrawal,
} from '@/fx/savings';

export const SAVINGS_CONFIRM_BUTTON_PREFIX = 'savings-confirm:';
export const SAVINGS_CANCEL_BUTTON_PREFIX = 'savings-cancel:';
export const SAVINGS_WITHDRAW_CONFIRM_BUTTON_PREFIX = 'savings-withdraw-confirm:';
export const SAVINGS_WITHDRAW_CANCEL_BUTTON_PREFIX = 'savings-withdraw-cancel:';
export const SAVINGS_WITHDRAW_CHAIN_BUTTON_PREFIX = 'savings-withdraw-chain:';

type Params = {
    extractedArguments: Record<string, unknown> | null;
    botParams: PhoneNumberParams & { waDisplayName: string };
    user: UserV2Record;
};

export type SavingsPromptResponse = { response: string; resetSession: boolean };

const sendWithdrawalQuote = async (input: {
    userId: string;
    amount: number | null;
    destinationChain: 'Base' | 'Solana';
    phoneParams: PhoneNumberParams;
}) => {
    const quote = await prepareWithdrawal({
        userId: input.userId,
        amountUsdc: input.amount == null ? null : String(input.amount),
        destinationChain: input.destinationChain,
    });
    await WhatsAppBotService.sendWhatsappMessage(
        input.phoneParams.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: input.phoneParams.userPhoneNumber,
            headerText: 'Confirm Azza Savings withdrawal',
            bodyText: [
                quote.mode === 'full'
                    ? `Withdraw: *full balance (about ${quote.quotedPositionUsdc} USDC)*`
                    : `Withdraw: *${quote.amountUsdc} USDC*`,
                `Destination: your Azza ${quote.destinationChain} wallet`,
                `Fees: up to ${quote.maxFeeUsdc} USDC`,
                'Fees are deducted from your USDC payout. No XLM needed.',
                `Pool utilization: ${new Decimal(quote.utilization).mul(100).toFixed(2)}%`,
                quote.liquidityDelayed
                    ? 'Pool liquidity is constrained. After confirmation, Azza will retry for up to one hour.'
                    : null,
                '',
                'Confirm within 10 minutes.',
            ]
                .filter((line) => line !== null)
                .join('\n'),
            replyButtons: [
                {
                    id: `${SAVINGS_WITHDRAW_CONFIRM_BUTTON_PREFIX}${quote.withdrawalId}`,
                    title: 'Confirm',
                },
                {
                    id: `${SAVINGS_WITHDRAW_CANCEL_BUTTON_PREFIX}${quote.withdrawalId}`,
                    title: 'Cancel',
                },
            ],
        })
    );
};

export const handleSaveToSavingsPrompt = async (params: Params): Promise<SavingsPromptResponse> => {
    const token = params.extractedArguments?.token;
    if (token && String(token).toUpperCase() !== 'USDC') {
        await WhatsAppBotService.sendWhatsappMessage(
            params.botParams.businessPhoneNumberId,
            MessageGenerators.generateTextMessage(
                params.botParams.userPhoneNumber,
                'Azza Savings supports USDC only. Enter an amount such as 250 USDC.'
            )
        );
        return { response: 'Azza Savings supports USDC only.', resetSession: true };
    }
    const amount = params.extractedArguments?.amount;
    await showSavingsEstimate(
        { user: params.user, phoneParams: params.botParams },
        amount == null ? undefined : String(amount)
    );
    return {
        response: 'Azza Savings estimate sent. Reply YES to continue, or enter a new USDC amount.',
        resetSession: true,
    };
};

export const sendSavingsDepositQuote = async (
    ctx: { user: UserV2Record; phoneParams: PhoneNumberParams },
    amountUsdc: string
) => {
    const params = { user: ctx.user, botParams: ctx.phoneParams };
    const quote = await prepareDeposit({ userId: params.user.id, amountUsdc });
    await setSavingsSession(params.user.id, { stage: 'quoted', operationId: quote.operationId });
    await WhatsAppBotService.sendWhatsappMessage(
        params.botParams.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: params.botParams.userPhoneNumber,
            headerText: 'Confirm Azza Savings deposit',
            bodyText: [
                `Save: *${quote.amountUsdc} USDC*`,
                `Source: ${quote.sourceChain}`,
                `Fees: up to ${quote.maximumFeeUsdc} USDC`,
                `Total wallet debit: up to ${new Decimal(quote.amountUsdc).plus(quote.maximumFeeUsdc).toFixed(7)} USDC`,
                'Fees are added to your savings amount. No XLM needed.',
                `Current APY: ${formatSavingsApy(quote.currentApy)}`,
                '',
                quote.resumed
                    ? 'This is your existing quote. Confirm or cancel it before requesting another.'
                    : null,
                'APY is variable. Tap Confirm to enter your PIN securely within 10 minutes.',
            ]
                .filter((line) => line !== null)
                .join('\n'),
            replyButtons: [
                { id: `${SAVINGS_CONFIRM_BUTTON_PREFIX}${quote.operationId}`, title: 'Confirm' },
                { id: `${SAVINGS_CANCEL_BUTTON_PREFIX}${quote.operationId}`, title: 'Cancel' },
                { id: SAVINGS_HELP, title: 'How it works' },
            ],
        })
    );
    return { response: 'Savings confirmation sent.', resetSession: true };
};

export const handleSavingsBalancePrompt = async (
    params: Params
): Promise<SavingsPromptResponse> => {
    const balance = await getBalance({ userId: params.user.id });
    const response = [
        `Azza Savings balance: *${balance.currentBalanceUsdc} USDC*`,
        `Principal: ${balance.principalUsdc} USDC`,
        `Yield/loss: ${balance.yieldUsdc} USDC`,
        'currentApy' in balance && balance.currentApy
            ? `Current APY: ${formatSavingsApy(balance.currentApy)}`
            : null,
    ]
        .filter(Boolean)
        .join('\n');
    await WhatsAppBotService.sendWhatsappMessage(
        params.botParams.businessPhoneNumberId,
        MessageGenerators.generateTextMessage(params.botParams.userPhoneNumber, response)
    );
    return { response, resetSession: true };
};

export const handleWithdrawFromSavingsPrompt = async (
    params: Params
): Promise<SavingsPromptResponse> => {
    const rawAmount = params.extractedArguments?.amount;
    const amount = rawAmount == null ? null : z.coerce.number().positive().parse(rawAmount);
    const destinationChain = z
        .enum(['Base', 'Solana'])
        .nullable()
        .parse(params.extractedArguments?.destinationChain ?? null);
    if (!destinationChain) {
        const amountToken = amount == null ? 'full' : String(amount);
        await WhatsAppBotService.sendWhatsappMessage(
            params.botParams.businessPhoneNumberId,
            MessageGenerators.generateInteractiveButtonMessage({
                recipient: params.botParams.userPhoneNumber,
                headerText: 'Choose withdrawal chain',
                bodyText: 'Where should Azza send your Azza Savings withdrawal?',
                replyButtons: [
                    {
                        id: `${SAVINGS_WITHDRAW_CHAIN_BUTTON_PREFIX}Base:${amountToken}`,
                        title: 'Base',
                    },
                    {
                        id: `${SAVINGS_WITHDRAW_CHAIN_BUTTON_PREFIX}Solana:${amountToken}`,
                        title: 'Solana',
                    },
                ],
            })
        );
        return { response: 'Savings withdrawal chain selection sent.', resetSession: true };
    }
    await sendWithdrawalQuote({
        userId: params.user.id,
        amount,
        destinationChain,
        phoneParams: params.botParams,
    });
    return { response: 'Savings withdrawal confirmation sent.', resetSession: true };
};

export const handleSavingsButtonReply = async (params: {
    buttonId: string;
    user: UserV2Record;
    phoneParams: PhoneNumberParams;
}): Promise<boolean> => {
    if (await handleSavingsJourneyButton(params)) return true;
    const confirm = params.buttonId.startsWith(SAVINGS_CONFIRM_BUTTON_PREFIX);
    const cancel = params.buttonId.startsWith(SAVINGS_CANCEL_BUTTON_PREFIX);
    const withdrawConfirm = params.buttonId.startsWith(SAVINGS_WITHDRAW_CONFIRM_BUTTON_PREFIX);
    const withdrawCancel = params.buttonId.startsWith(SAVINGS_WITHDRAW_CANCEL_BUTTON_PREFIX);
    const withdrawChain = params.buttonId.startsWith(SAVINGS_WITHDRAW_CHAIN_BUTTON_PREFIX);
    if (!confirm && !cancel && !withdrawConfirm && !withdrawCancel && !withdrawChain) return false;
    if (withdrawChain) {
        const [chain, amountToken] = params.buttonId
            .slice(SAVINGS_WITHDRAW_CHAIN_BUTTON_PREFIX.length)
            .split(':');
        try {
            await sendWithdrawalQuote({
                userId: params.user.id,
                amount:
                    amountToken === 'full' ? null : z.coerce.number().positive().parse(amountToken),
                destinationChain: z.enum(['Base', 'Solana']).parse(chain),
                phoneParams: params.phoneParams,
            });
        } catch (error) {
            void logger.error('Savings withdrawal quote failed', {
                userId: params.user.id,
                error: parseUnknownError(error),
            });
            const message =
                typeof error === 'object' && error && 'message' in error
                    ? savingsUserMessage(String(error.message))
                    : 'Unable to prepare this savings withdrawal.';
            await WhatsAppBotService.sendWhatsappMessage(
                params.phoneParams.businessPhoneNumberId,
                MessageGenerators.generateTextMessage(params.phoneParams.userPhoneNumber, message)
            );
        }
        return true;
    }
    const operationId = params.buttonId.slice(
        (confirm
            ? SAVINGS_CONFIRM_BUTTON_PREFIX
            : cancel
              ? SAVINGS_CANCEL_BUTTON_PREFIX
              : withdrawConfirm
                ? SAVINGS_WITHDRAW_CONFIRM_BUTTON_PREFIX
                : SAVINGS_WITHDRAW_CANCEL_BUTTON_PREFIX
        ).length
    );
    let text: string;
    try {
        if (withdrawConfirm) {
            const result = await confirmWithdrawal({
                userId: params.user.id,
                withdrawalId: operationId,
            });
            text = result.expired
                ? 'This withdrawal quote expired. Your funds remain in Azza Savings.'
                : result.status === 'liquidity_pending'
                  ? result.duplicate
                      ? 'This withdrawal was already confirmed and is waiting for pool liquidity.'
                      : 'Withdrawal confirmed. I’ll retry safely for up to one hour and notify you when it completes.'
                  : `This withdrawal is already ${result.status}.`;
        } else if (withdrawCancel) {
            const result = await cancelWithdrawal({
                userId: params.user.id,
                withdrawalId: operationId,
            });
            text =
                result.status === 'cancelled'
                    ? 'Savings withdrawal cancelled. Your funds remain in Azza Savings.'
                    : `This withdrawal is already ${result.status}.`;
        } else if (confirm) {
            if (!params.user.transactionPinHash) {
                await WhatsAppBotService.sendSetTransactionPinMessage(
                    params.user,
                    params.phoneParams,
                    { displayName: params.user.firstName ?? 'there' }
                );
                return true;
            }
            const { createSavingsAuthorization } = await import('./authorization');
            const { token, summary } = await createSavingsAuthorization(
                params.user.id,
                operationId
            );
            const { default: ConfirmationFlow } =
                await import('@/app/WhatsAppBot/WhatsAppFlows/WhatsAppBotTransactionConfirmationFlowService');
            const { convertAsciiStringToBase64 } = await import('@/resources/utils/encryption');
            const message = ConfirmationFlow.withPhoneNumberId(
                params.phoneParams
                    .businessPhoneNumberId as import('@/app/WhatsAppBot/WhatsAppFlows/config').PhoneNumberId
            ).createTransactionConfirmationFlowMessage({
                transactionSummary: summary,
                transactionMessageBody: `${summary}\n\nEnter your PIN in the secure form to approve. Never send your PIN in chat.`,
                msgRecipient: params.phoneParams.userPhoneNumber,
                transactionDetails: {
                    transactionType: 'SAVINGS_DEPOSIT',
                    userId: convertAsciiStringToBase64(params.user.id),
                    authorizationToken: token,
                },
            });
            await WhatsAppBotService.sendWhatsappMessage(
                params.phoneParams.businessPhoneNumberId,
                message
            );
            return true;
        } else {
            const result = await cancelDeposit({ userId: params.user.id, operationId });
            await clearSavingsSession(params.user.id);
            text =
                result.status === 'cancelled'
                    ? 'Savings deposit cancelled. No funds were debited.'
                    : `This savings request is already ${result.status}.`;
        }
    } catch (error) {
        const safeTaggedError =
            typeof error === 'object' &&
            error &&
            '_tag' in error &&
            (error._tag === 'SavingsUnavailableError' || error._tag === 'SavingsInvariantError') &&
            'message' in error;
        void logger.error('Savings confirmation failed', {
            operationId,
            error: parseUnknownError(error),
        });
        text = safeTaggedError
            ? savingsUserMessage(String(error.message))
            : 'Unable to process this savings confirmation. Check your savings status before trying again.';
    }
    await WhatsAppBotService.sendWhatsappMessage(
        params.phoneParams.businessPhoneNumberId,
        MessageGenerators.generateTextMessage(params.phoneParams.userPhoneNumber, text)
    );
    return true;
};
