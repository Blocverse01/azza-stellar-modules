import {
    getCrossBorderFxPreview,
    quoteCrossBorderTransfer,
    type SupportedCrossBorderCountry,
} from '@/app/CrossBorder/cross-border';
import { formatCrossBorderPreviewAmountLines } from '@/app/CrossBorder/quote-pricing';
import FiatRampsRpcService from '@/app/FiatRamp/grpcService/FiatRampsRpcService';
import {
    findBank,
    findBankCandidates,
    findTopBankMatch,
} from '@/app/ai/conversation/tools/resolve-bank';
import yellowCardService from '@/services/yellowcard.service';

const GH_MOMO_PROVIDERS = [
    { name: 'MTN', slug: 'mtn' },
    { name: 'Airtel', slug: 'airtel' },
    { name: 'Vodafone', slug: 'vodafone' },
] as const;

const UG_MOMO_PROVIDERS = [
    { name: 'MTN', slug: 'mtn' },
    { name: 'Airtel', slug: 'airtel' },
] as const;

const BJ_MOMO_PROVIDERS = [
    { name: 'MTN', slug: 'mtn' },
    { name: 'Moov', slug: 'moov' },
] as const;

import MessageGenerators from '@/app/WhatsAppBot/MessageGenerators';
import WhatsAppBotService from '@/app/WhatsAppBot/WhatsAppBotService';
import type { PhoneNumberParams } from '@/app/WhatsAppBot/WhatsAppBotType';
import type { UserV2Record } from '@/app/User/UserServiceV2';
import { CB_PAY_BANK_TRANSFER_BUTTON_ID, CB_PAY_AZZA_WALLET_BUTTON_ID } from '@/constants/strings';
import { prettifyNumber } from '@/resources/utils/currency';
import {
    clearCrossBorderSession,
    getCrossBorderSession,
    setCrossBorderSession,
    type CrossBorderSessionData,
} from './session.service';
import {
    applyKesClassificationToPayArgs,
    honeyCoinAccountName,
    kesPreviewDestinationLine,
} from '@/app/pay/kes-destination';

async function quoteForSend(
    country: SupportedCrossBorderCountry,
    ngnAmount: number | null | undefined,
    localAmount: number | null | undefined
) {
    if (ngnAmount && ngnAmount > 0) {
        return quoteCrossBorderTransfer({ recipientCountry: country, principalNgn: ngnAmount });
    }
    return quoteCrossBorderTransfer({
        recipientCountry: country,
        recipientAmount: localAmount as number,
    });
}

export type InitiateCrossBorderParams = {
    recipientPhone: string | null;
    recipientBankAccount: string | null;
    recipientName: string;
    network: string | null;
    bankName: string | null;
    ghsAmount: number | null;
    zarAmount: number | null;
    kesAmount: number | null;
    rwfAmount: number | null;
    ugxAmount: number | null;
    xofAmount: number | null;
    gbpAmount: number | null;
    /** UK sort code (6 digits, e.g. "041307"). GB only. */
    sortCode: string | null;
    ngnAmount: number | null;
    recipientCountry: 'GH' | 'ZA' | 'KE' | 'RW' | 'UG' | 'BJ' | 'GB';
    kesDestinationType?: 'momo' | 'paybill' | 'till' | null;
    accountReference?: string | null;
    user: UserV2Record;
    phoneParams: PhoneNumberParams;
};

export async function executeCrossBorderPayment(
    params: InitiateCrossBorderParams
): Promise<string> {
    const { recipientName, recipientCountry, ngnAmount, phoneParams, user } = params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    // Always start fresh — clear any stale session from a previous transfer
    await clearCrossBorderSession(user.id);

    if (recipientCountry === 'ZA') {
        return _executeZaFlow(params);
    }

    if (recipientCountry === 'UG') {
        return _executeUgFlow(params);
    }

    if (recipientCountry === 'KE') {
        return _executeKeFlow(params);
    }

    if (recipientCountry === 'RW') {
        return _executeRwFlow(params);
    }

    if (recipientCountry === 'BJ') {
        return _executeBjFlow(params);
    }

    if (recipientCountry === 'GB') {
        return _executeGbFlow(params);
    }

    // ── GH path ──────────────────────────────────────────────────────────────
    const { recipientPhone, network, ghsAmount } = params;

    if (!recipientPhone) {
        return 'Recipient phone number is missing. Please ask the user for the Ghana MoMo phone number.';
    }

    if (!ngnAmount && !ghsAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in GHS or NGN).';
    }

    // Resolve network slug from the provided string
    let resolvedSlug: string | null = null;
    let resolvedLabel: string | null = null;

    if (network) {
        const lower = network.toLowerCase();
        const match = GH_MOMO_PROVIDERS.find(
            (p) => p.name.toLowerCase().includes(lower) || lower.includes(p.name.toLowerCase())
        );
        if (match) {
            resolvedSlug = match.slug;
            resolvedLabel = match.name;
        }
    }

    // If network not resolved, send interactive network selection list
    if (!resolvedSlug) {
        let pendingNgn = ngnAmount ?? 0;
        let pendingGhs = ghsAmount ?? 0;

        if (!pendingNgn && pendingGhs) {
            const ratePreview = await getCrossBorderFxPreview('GH', 1);
            pendingNgn = pendingGhs / ratePreview.fxRate;
        }

        const partialSession: CrossBorderSessionData = {
            recipientCountry: 'GH',
            recipientPhone,
            recipientName,
            ngnAmount: pendingNgn,
            ghsAmount: pendingGhs,
            zarAmount: 0,
            ugxAmount: 0,
            kesAmount: 0,
            fxRate: 0,
            state: 'awaiting_network',
        };
        await setCrossBorderSession(user.id, partialSession);

        const networkPrompt = [
            `📱 I need to know which mobile money provider ${recipientName} uses.`,
            ``,
            `📋 Please choose from our supported providers:`,
            ...GH_MOMO_PROVIDERS.map((p) => `- ${p.name}`),
            ``,
            `Reply with the provider name (e.g. "${GH_MOMO_PROVIDERS[0].name}")`,
        ].join('\n');

        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(userPhoneNumber, networkPrompt)
        );

        return 'Network selection prompt sent. Waiting for user to reply with provider name.';
    }

    const quote = await quoteForSend('GH', ngnAmount, ghsAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedGhsAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;

    const session: CrossBorderSessionData = {
        recipientCountry: 'GH',
        recipientPhone,
        recipientName,
        networkSlug: resolvedSlug,
        networkLabel: resolvedLabel!,
        ngnAmount: computedNgnAmount,
        ghsAmount: computedGhsAmount,
        zarAmount: 0,
        ugxAmount: 0,
        kesAmount: 0,
        fxRate,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, session);

    await _sendGhPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName,
        recipientPhone,
        networkLabel: resolvedLabel!,
        ngnAmount: quote.totalNgn,
        ghsAmount: computedGhsAmount,
        fxRate,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

async function _executeZaFlow(params: InitiateCrossBorderParams): Promise<string> {
    const {
        recipientBankAccount,
        recipientName,
        bankName,
        zarAmount,
        ngnAmount,
        phoneParams,
        user,
    } = params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    if (!recipientBankAccount) {
        return 'Bank account number is missing. Please ask the user for the South African bank account number.';
    }

    if (!ngnAmount && !zarAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in ZAR or NGN).';
    }

    // Resolve bank from the provided name
    let resolvedBankCode: string | null = null;
    let resolvedBankName: string | null = null;

    if (bankName) {
        const banks = await _fetchZaBanks();
        const result = await _resolveZaBank(banks, bankName);
        if (result.type === 'resolved') {
            resolvedBankCode = result.bank.networkId;
            resolvedBankName = result.bank.name;
        }
        // 'ambiguous' and 'not_found' fall through to the awaiting_bank prompt
    }

    if (!resolvedBankCode) {
        let pendingNgn = ngnAmount ?? 0;
        let pendingZar = zarAmount ?? 0;

        if (!pendingNgn && pendingZar) {
            const ratePreview = await getCrossBorderFxPreview('ZA', 1);
            pendingNgn = pendingZar / ratePreview.fxRate;
        }

        const banks = await _fetchZaBanks();

        const partialSession: CrossBorderSessionData = {
            recipientCountry: 'ZA',
            recipientPhone: '',
            recipientName,
            ngnAmount: pendingNgn,
            ghsAmount: 0,
            zarAmount: pendingZar,
            ugxAmount: 0,
            kesAmount: 0,
            fxRate: 0,
            recipientBankAccount,
            zaBanks: banks,
            state: 'awaiting_bank',
        };
        await setCrossBorderSession(user.id, partialSession);
        const bankPrompt = `🏦 Which bank is this account registered with?\n\nReply with the bank name (e.g. "FNB", "Capitec Bank", "Investec Bank").`;

        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(userPhoneNumber, bankPrompt)
        );

        return 'Bank selection prompt sent. Waiting for user to reply with bank name.';
    }

    // Use the account holder name provided by the user — YellowCard does not
    // support SA bank account name resolution.
    const resolvedAccountName = recipientName ?? '';

    const quote = await quoteForSend('ZA', ngnAmount, zarAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedZarAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;

    const session: CrossBorderSessionData = {
        recipientCountry: 'ZA',
        recipientPhone: '',
        recipientName: resolvedAccountName,
        ngnAmount: computedNgnAmount,
        ghsAmount: 0,
        zarAmount: computedZarAmount,
        ugxAmount: 0,
        kesAmount: 0,
        fxRate,
        recipientBankAccount,
        recipientBankCode: resolvedBankCode,
        recipientBankName: resolvedBankName!,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, session);

    await _sendZaPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName: resolvedAccountName,
        recipientBankAccount,
        bankName: resolvedBankName!,
        ngnAmount: quote.totalNgn,
        zarAmount: computedZarAmount,
        fxRate,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

const KE_MOMO_PROVIDERS = [
    { name: 'M-PESA', slug: 'mpesa' },
    { name: 'Safaricom', slug: 'mpesa' },
] as const;

async function _executeKeFlow(params: InitiateCrossBorderParams): Promise<string> {
    const { recipientPhone, recipientName, network, kesAmount, ngnAmount, phoneParams, user } =
        params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    const classified = applyKesClassificationToPayArgs({
        destinationIdentifier: recipientPhone,
        recipientName,
        accountReference: params.accountReference ?? null,
        kesDestinationType: params.kesDestinationType ?? null,
        providerOrBankName: network,
    });
    const kesDest = classified.destination;

    if (kesDest.kind === 'ambiguous') {
        return `${kesDest.merchantNumber} could be a Paybill or a Till. Is this a Paybill or a Till?`;
    }
    if (kesDest.kind === 'incomplete' && kesDest.need === 'account_reference') {
        return `What's the account reference for Paybill ${kesDest.merchantNumber ?? recipientPhone}?`;
    }

    if (!recipientPhone && kesDest.kind !== 'paybill' && kesDest.kind !== 'till') {
        return 'Recipient phone number is missing. Please ask the user for the Kenya M-PESA phone number, Paybill, or Till.';
    }

    if (!ngnAmount && !kesAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in KES or NGN).';
    }

    const explicitMatch = network
        ? KE_MOMO_PROVIDERS.find(
              (p) =>
                  p.name.toLowerCase().includes(network.toLowerCase()) ||
                  network.toLowerCase().includes(p.name.toLowerCase())
          )
        : null;
    const resolvedSlug =
        kesDest.kind === 'paybill' || kesDest.kind === 'till'
            ? kesDest.kind
            : (explicitMatch?.slug ?? 'mpesa');
    const resolvedLabel =
        kesDest.kind === 'paybill' || kesDest.kind === 'till'
            ? kesDest.kind === 'paybill'
                ? 'Paybill'
                : 'Till'
            : (explicitMatch?.name ?? 'M-PESA');
    const networkWasAssumed = kesDest.kind === 'momo' && !explicitMatch;

    const quote = await quoteForSend('KE', ngnAmount, kesAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedKesAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;
    const resolvedPhone =
        kesDest.kind === 'paybill'
            ? kesDest.businessNumber
            : kesDest.kind === 'till'
              ? kesDest.tillNumber
              : kesDest.kind === 'momo'
                ? kesDest.phoneNumber
                : (recipientPhone ?? '');
    const resolvedName =
        kesDest.kind === 'paybill' || kesDest.kind === 'till'
            ? honeyCoinAccountName(kesDest)
            : recipientName;

    const session: CrossBorderSessionData = {
        recipientCountry: 'KE',
        recipientPhone: resolvedPhone,
        recipientName: resolvedName,
        networkSlug: resolvedSlug,
        networkLabel: resolvedLabel,
        ngnAmount: computedNgnAmount,
        ghsAmount: 0,
        zarAmount: 0,
        ugxAmount: 0,
        kesAmount: computedKesAmount,
        fxRate,
        state: 'awaiting_payment_method',
        ...(kesDest.kind === 'paybill' || kesDest.kind === 'till' || kesDest.kind === 'momo'
            ? { kesDestinationType: kesDest.kind }
            : {}),
        ...(kesDest.kind === 'paybill' ? { accountReference: kesDest.accountReference } : {}),
    };
    await setCrossBorderSession(user.id, session);

    await _sendKePreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName: resolvedName,
        recipientPhone: resolvedPhone,
        networkLabel: resolvedLabel,
        networkWasAssumed,
        ngnAmount: quote.totalNgn,
        kesAmount: computedKesAmount,
        fxRate,
        kesDestinationType: session.kesDestinationType,
        accountReference: session.accountReference,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

const RW_MOMO_PROVIDERS = [
    { name: 'MTN', slug: 'mtn' },
    { name: 'Airtel', slug: 'airtel' },
] as const;

async function _executeRwFlow(params: InitiateCrossBorderParams): Promise<string> {
    const { recipientPhone, recipientName, network, ngnAmount, phoneParams, user } = params;
    const rwfAmount = params.rwfAmount;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    if (!recipientPhone) {
        return 'Recipient phone number is missing. Please ask the user for the Rwanda MoMo phone number.';
    }

    if (!ngnAmount && !rwfAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in RWF or NGN).';
    }

    // Resolve network slug from the provided string
    let resolvedSlug: string | null = null;
    let resolvedLabel: string | null = null;

    if (network) {
        const lower = network.toLowerCase();
        const match = RW_MOMO_PROVIDERS.find(
            (p) => p.name.toLowerCase().includes(lower) || lower.includes(p.name.toLowerCase())
        );
        if (match) {
            resolvedSlug = match.slug;
            resolvedLabel = match.name;
        }
    }

    // If network not resolved, send interactive network selection list
    if (!resolvedSlug) {
        let pendingNgn = ngnAmount ?? 0;
        let pendingRwf = rwfAmount ?? 0;

        if (!pendingNgn && pendingRwf) {
            const ratePreview = await getCrossBorderFxPreview('RW', 1);
            pendingNgn = pendingRwf / ratePreview.fxRate;
        }

        const partialSession: CrossBorderSessionData = {
            recipientCountry: 'RW',
            recipientPhone,
            recipientName,
            ngnAmount: pendingNgn,
            ghsAmount: 0,
            zarAmount: 0,
            kesAmount: 0,
            ugxAmount: 0,
            rwfAmount: pendingRwf,
            fxRate: 0,
            state: 'awaiting_network',
        };
        await setCrossBorderSession(user.id, partialSession);

        const networkPrompt = [
            `\ud83d\udcf1 I need to know which mobile money provider ${recipientName} uses.`,
            ``,
            `\ud83d\udccb Please choose from our supported providers:`,
            ...RW_MOMO_PROVIDERS.map((p) => `- ${p.name}`),
            ``,
            `Reply with the provider name (e.g. "${RW_MOMO_PROVIDERS[0].name}")`,
        ].join('\n');

        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(userPhoneNumber, networkPrompt)
        );

        return 'Network selection prompt sent. Waiting for user to reply with provider name.';
    }

    const quote = await quoteForSend('RW', ngnAmount, rwfAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedRwfAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;

    const session: CrossBorderSessionData = {
        recipientCountry: 'RW',
        recipientPhone,
        recipientName,
        networkSlug: resolvedSlug,
        networkLabel: resolvedLabel!,
        ngnAmount: computedNgnAmount,
        ghsAmount: 0,
        zarAmount: 0,
        kesAmount: 0,
        ugxAmount: 0,
        rwfAmount: computedRwfAmount,
        fxRate,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, session);

    await _sendRwPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName,
        recipientPhone,
        networkLabel: resolvedLabel!,
        ngnAmount: quote.totalNgn,
        rwfAmount: computedRwfAmount,
        fxRate,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

async function _executeUgFlow(params: InitiateCrossBorderParams): Promise<string> {
    const { recipientPhone, recipientName, network, ngnAmount, phoneParams, user } = params;
    const ugxAmount = params.ugxAmount;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    if (!recipientPhone) {
        return 'Recipient phone number is missing. Please ask the user for the Uganda MoMo phone number.';
    }

    if (!ngnAmount && !ugxAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in UGX or NGN).';
    }

    // Resolve network slug from the provided string
    let resolvedSlug: string | null = null;
    let resolvedLabel: string | null = null;

    if (network) {
        const lower = network.toLowerCase();
        const match = UG_MOMO_PROVIDERS.find(
            (p) => p.name.toLowerCase().includes(lower) || lower.includes(p.name.toLowerCase())
        );
        if (match) {
            resolvedSlug = match.slug;
            resolvedLabel = match.name;
        }
    }

    // If network not resolved, send interactive network selection list
    if (!resolvedSlug) {
        let pendingNgn = ngnAmount ?? 0;
        let pendingUgx = ugxAmount ?? 0;

        if (!pendingNgn && pendingUgx) {
            const ratePreview = await getCrossBorderFxPreview('UG', 1);
            pendingNgn = pendingUgx / ratePreview.fxRate;
        }

        const partialSession: CrossBorderSessionData = {
            recipientCountry: 'UG',
            recipientPhone,
            recipientName,
            ngnAmount: pendingNgn,
            ghsAmount: 0,
            zarAmount: 0,
            kesAmount: 0,
            ugxAmount: pendingUgx,
            fxRate: 0,
            state: 'awaiting_network',
        };
        await setCrossBorderSession(user.id, partialSession);

        const networkPrompt = [
            `\ud83d\udcf1 I need to know which mobile money provider ${recipientName} uses.`,
            ``,
            `\ud83d\udccb Please choose from our supported providers:`,
            ...UG_MOMO_PROVIDERS.map((p) => `- ${p.name}`),
            ``,
            `Reply with the provider name (e.g. "${UG_MOMO_PROVIDERS[0].name}")`,
        ].join('\n');

        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(userPhoneNumber, networkPrompt)
        );

        return 'Network selection prompt sent. Waiting for user to reply with provider name.';
    }

    const quote = await quoteForSend('UG', ngnAmount, ugxAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedUgxAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;

    const session: CrossBorderSessionData = {
        recipientCountry: 'UG',
        recipientPhone,
        recipientName,
        networkSlug: resolvedSlug,
        networkLabel: resolvedLabel!,
        ngnAmount: computedNgnAmount,
        ghsAmount: 0,
        zarAmount: 0,
        kesAmount: 0,
        ugxAmount: computedUgxAmount,
        fxRate,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, session);

    await _sendUgPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName,
        recipientPhone,
        networkLabel: resolvedLabel!,
        ngnAmount: quote.totalNgn,
        ugxAmount: computedUgxAmount,
        fxRate,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

async function _executeBjFlow(params: InitiateCrossBorderParams): Promise<string> {
    const { recipientPhone, recipientName, network, ngnAmount, phoneParams, user } = params;
    const xofAmount = params.xofAmount;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    if (!recipientPhone) {
        return 'Recipient phone number is missing. Please ask the user for the Benin MoMo phone number.';
    }

    if (!ngnAmount && !xofAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in XOF or NGN).';
    }

    // Resolve network slug from the provided string
    let resolvedSlug: string | null = null;
    let resolvedLabel: string | null = null;

    if (network) {
        const lower = network.toLowerCase();
        const match = BJ_MOMO_PROVIDERS.find(
            (p) => p.name.toLowerCase().includes(lower) || lower.includes(p.name.toLowerCase())
        );
        if (match) {
            resolvedSlug = match.slug;
            resolvedLabel = match.name;
        }
    }

    // If network not resolved, send interactive network selection prompt
    if (!resolvedSlug) {
        let pendingNgn = ngnAmount ?? 0;
        let pendingXof = xofAmount ?? 0;

        if (!pendingNgn && pendingXof) {
            const ratePreview = await getCrossBorderFxPreview('BJ', 1);
            pendingNgn = pendingXof / ratePreview.fxRate;
        }

        const partialSession: CrossBorderSessionData = {
            recipientCountry: 'BJ',
            recipientPhone,
            recipientName,
            ngnAmount: pendingNgn,
            ghsAmount: 0,
            zarAmount: 0,
            kesAmount: 0,
            ugxAmount: 0,
            xofAmount: pendingXof,
            fxRate: 0,
            state: 'awaiting_network',
        };
        await setCrossBorderSession(user.id, partialSession);

        const networkPrompt = [
            `📱 I need to know which mobile money provider ${recipientName} uses.`,
            ``,
            `📋 Please choose from our supported providers:`,
            ...BJ_MOMO_PROVIDERS.map((p) => `- ${p.name}`),
            ``,
            `Reply with the provider name (e.g. "${BJ_MOMO_PROVIDERS[0].name}")`,
        ].join('\n');

        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(userPhoneNumber, networkPrompt)
        );

        return 'Network selection prompt sent. Waiting for user to reply with provider name.';
    }

    const quote = await quoteForSend('BJ', ngnAmount, xofAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedXofAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;

    const session: CrossBorderSessionData = {
        recipientCountry: 'BJ',
        recipientPhone,
        recipientName,
        networkSlug: resolvedSlug,
        networkLabel: resolvedLabel!,
        ngnAmount: computedNgnAmount,
        ghsAmount: 0,
        zarAmount: 0,
        kesAmount: 0,
        ugxAmount: 0,
        xofAmount: computedXofAmount,
        fxRate,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, session);

    await _sendBjPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName,
        recipientPhone,
        networkLabel: resolvedLabel!,
        ngnAmount: quote.totalNgn,
        xofAmount: computedXofAmount,
        fxRate,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

async function _executeGbFlow(params: InitiateCrossBorderParams): Promise<string> {
    const {
        recipientBankAccount,
        recipientName,
        bankName,
        gbpAmount,
        ngnAmount,
        sortCode,
        phoneParams,
        user,
    } = params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    if (!recipientBankAccount) {
        return 'UK bank account number is missing. Please ask the user for their 8-digit UK account number.';
    }

    if (!ngnAmount && !gbpAmount) {
        return 'Amount is missing. Please ask the user how much they want to send (in GBP or NGN).';
    }

    if (!sortCode) {
        return 'Sort code is missing. Please ask the user for their 6-digit UK sort code.';
    }

    // Normalise sort code — strip dashes so we always store 6 digits
    const normalisedSortCode = sortCode.replace(/[-\s]/g, '').trim();

    const quote = await quoteForSend('GB', ngnAmount, gbpAmount);
    const computedNgnAmount = quote.principalNgn;
    const computedGbpAmount = quote.recipientAmount;
    const fxRate = quote.fxRate;

    const session: CrossBorderSessionData = {
        recipientCountry: 'GB',
        recipientPhone: '',
        recipientName,
        ngnAmount: computedNgnAmount,
        ghsAmount: 0,
        zarAmount: 0,
        ugxAmount: 0,
        kesAmount: 0,
        gbpAmount: computedGbpAmount,
        fxRate,
        recipientBankAccount,
        recipientSortCode: normalisedSortCode,
        recipientBankName: bankName ?? undefined,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, session);

    await _sendGbPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName,
        recipientBankAccount,
        sortCode: normalisedSortCode,
        bankName: bankName ?? 'UK Bank',
        ngnAmount: quote.totalNgn,
        gbpAmount: computedGbpAmount,
        fxRate,
    });

    return 'Transfer preview sent. Waiting for user to select payment method.';
}

const ZA_WITHDRAW_CHANNEL_ID = '00000000-0000-4000-8000-000000000118';

async function _fetchZaBanks(): Promise<{ name: string; networkId: string }[]> {
    // Resolve the real bank channel ID for ZA dynamically — the hardcoded
    // ZA_WITHDRAW_CHANNEL_ID may not appear in network.channelIds across environments.
    const { channels } = await yellowCardService.getChannels('ZA', 'withdraw');
    const bankChannel = channels.find((c) => c.channelName === 'bank');
    const channelId = bankChannel?.channelId ?? ZA_WITHDRAW_CHANNEL_ID;

    const networks = await FiatRampsRpcService.getPaymentNetworks('ZA', channelId);
    return networks.map((n) => ({ name: n.name, networkId: n.networkId }));
}

type ZaBankResolveResult =
    | { type: 'resolved'; bank: { name: string; networkId: string } }
    | { type: 'ambiguous'; candidates: { name: string; networkId: string }[] }
    | { type: 'not_found' };

async function _resolveZaBank(
    banks: { name: string; networkId: string }[],
    input: string
): Promise<ZaBankResolveResult> {
    // Auto-select when one bank clearly wins (e.g. exact or near-exact match)
    const topMatch = findTopBankMatch(banks, input);
    if (topMatch) return { type: 'resolved', bank: topMatch };

    // Narrow candidates for disambiguation — only show when a small, meaningful set matches
    const candidates = findBankCandidates(banks, input);
    if (candidates.length === 1) return { type: 'resolved', bank: candidates[0]! };
    if (candidates.length > 1 && candidates.length <= 3) return { type: 'ambiguous', candidates };

    // Too many candidates (usually noise from shared "bank" suffix) or none — let LLM resolve
    const llmMatch = await findBank(banks, input);
    if (llmMatch) return { type: 'resolved', bank: llmMatch };
    return { type: 'not_found' };
}

async function _sendGhPreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientPhone: string;
    networkLabel: string;
    ngnAmount: number;
    ghsAmount: number;
    fxRate: number;
}) {
    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        `To: *${p.recipientName}*`,
        `Network: ${p.networkLabel}`,
        `Phone: ${p.recipientPhone}`,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *${prettifyNumber(p.ghsAmount)} GHS*`,
            localAmount: p.ghsAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'GHS',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

async function _sendZaPreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientBankAccount: string;
    bankName: string;
    ngnAmount: number;
    zarAmount: number;
    fxRate: number;
}) {
    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        `To: *${p.recipientName}*`,
        `Bank: ${p.bankName}`,
        `Account: ${p.recipientBankAccount}`,
        `_Please confirm this account number is correct before proceeding._`,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *R${prettifyNumber(p.zarAmount)}*`,
            localAmount: p.zarAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'ZAR',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

async function _sendGbPreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientBankAccount: string;
    sortCode: string;
    bankName: string;
    ngnAmount: number;
    gbpAmount: number;
    fxRate: number;
}) {
    // Format sort code as XX-XX-XX for readability
    const formattedSortCode = p.sortCode.replace(/(\d{2})(\d{2})(\d{2})/, '$1-$2-$3');

    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        `To: *${p.recipientName}*`,
        `Bank: ${p.bankName}`,
        `Sort code: ${formattedSortCode}`,
        `Account: ${p.recipientBankAccount}`,
        '',
        `_Please confirm account details are correct before proceeding._`,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *£${prettifyNumber(p.gbpAmount)}*`,
            localAmount: p.gbpAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'GBP',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

async function _sendKePreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientPhone: string;
    networkLabel: string;
    networkWasAssumed: boolean;
    ngnAmount: number;
    kesAmount: number;
    fxRate: number;
    kesDestinationType?: 'momo' | 'paybill' | 'till';
    accountReference?: string;
}) {
    const kesDest =
        p.kesDestinationType === 'paybill' && p.accountReference
            ? ({
                  kind: 'paybill' as const,
                  businessNumber: p.recipientPhone,
                  accountReference: p.accountReference,
                  accountName: p.recipientName,
              } as const)
            : p.kesDestinationType === 'till'
              ? ({
                    kind: 'till' as const,
                    tillNumber: p.recipientPhone,
                    accountName: p.recipientName,
                } as const)
              : null;

    const destinationLines = kesDest
        ? [`To: *${kesPreviewDestinationLine(kesDest)}*`]
        : [
              `To: *${p.recipientName}*`,
              p.networkWasAssumed
                  ? `Network: ${p.networkLabel} _(assumed — just tell me if different)_`
                  : `Network: ${p.networkLabel}`,
              `Phone: ${p.recipientPhone}`,
          ];

    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        ...destinationLines,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *KSh${prettifyNumber(p.kesAmount)}*`,
            localAmount: p.kesAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'KES',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

async function _sendRwPreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientPhone: string;
    networkLabel: string;
    ngnAmount: number;
    rwfAmount: number;
    fxRate: number;
}) {
    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        `To: *${p.recipientName}*`,
        `Network: ${p.networkLabel}`,
        `Phone: ${p.recipientPhone}`,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *${prettifyNumber(p.rwfAmount)} RWF*`,
            localAmount: p.rwfAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'RWF',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

async function _sendUgPreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientPhone: string;
    networkLabel: string;
    ngnAmount: number;
    ugxAmount: number;
    fxRate: number;
}) {
    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        `To: *${p.recipientName}*`,
        `Network: ${p.networkLabel}`,
        `Phone: ${p.recipientPhone}`,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *${prettifyNumber(p.ugxAmount)} UGX*`,
            localAmount: p.ugxAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'UGX',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

async function _sendBjPreview(p: {
    businessPhoneNumberId: string;
    userPhoneNumber: string;
    recipientName: string;
    recipientPhone: string;
    networkLabel: string;
    ngnAmount: number;
    xofAmount: number;
    fxRate: number;
}) {
    const previewBody = [
        `💸 *Transfer Preview*`,
        '',
        `To: *${p.recipientName}*`,
        `Network: ${p.networkLabel}`,
        `Phone: ${p.recipientPhone}`,
        '',
        ...formatCrossBorderPreviewAmountLines({
            receiveLine: `They receive: *${prettifyNumber(p.xofAmount)} XOF*`,
            localAmount: p.xofAmount,
            totalNgn: p.ngnAmount,
            localCurrency: 'XOF',
        }),
        '',
        'How would you like to pay?',
    ].join('\n');

    await WhatsAppBotService.sendWhatsappMessage(
        p.businessPhoneNumberId,
        MessageGenerators.generateInteractiveButtonMessage({
            recipient: p.userPhoneNumber,
            bodyText: previewBody,
            replyButtons: [
                { id: CB_PAY_BANK_TRANSFER_BUTTON_ID, title: 'Bank Transfer' },
                { id: CB_PAY_AZZA_WALLET_BUTTON_ID, title: 'Azza Wallet' },
            ],
        })
    );
}

export async function handleCrossborNetworkSelect(params: {
    networkSlug: string;
    networkLabel: string;
    user: UserV2Record;
    phoneParams: PhoneNumberParams;
}): Promise<void> {
    const { networkSlug, networkLabel, phoneParams, user } = params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    const session = await getCrossBorderSession(user.id);

    if (!session || session.state !== 'awaiting_network') {
        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(
                userPhoneNumber,
                'Your session has expired. Please start the transfer again.'
            )
        );
        return;
    }

    const country = session.recipientCountry as 'GH' | 'KE' | 'RW' | 'UG' | 'BJ';

    const localAmount =
        country === 'KE'
            ? session.kesAmount
            : country === 'RW'
              ? (session.rwfAmount ?? 0)
              : country === 'UG'
                ? session.ugxAmount
                : country === 'BJ'
                  ? (session.xofAmount ?? 0)
                  : session.ghsAmount;

    const ngnAmount =
        session.ngnAmount > 0
            ? session.ngnAmount
            : localAmount > 0
              ? (async () => {
                    const r = await getCrossBorderFxPreview(country, 1);
                    return localAmount / r.fxRate;
                })()
              : Promise.resolve(0);

    const resolvedNgn = await (typeof ngnAmount === 'number'
        ? Promise.resolve(ngnAmount)
        : ngnAmount);

    if (!resolvedNgn) {
        await clearCrossBorderSession(user.id);
        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(
                userPhoneNumber,
                'Session error. Please start the transfer again.'
            )
        );
        return;
    }

    const preview = await getCrossBorderFxPreview(country, resolvedNgn);

    const updatedSession: CrossBorderSessionData = {
        ...session,
        networkSlug,
        networkLabel,
        ngnAmount: resolvedNgn,
        ghsAmount: country === 'GH' ? preview.recipientAmount : 0,
        kesAmount: country === 'KE' ? preview.recipientAmount : 0,
        rwfAmount: country === 'RW' ? preview.recipientAmount : 0,
        ugxAmount: country === 'UG' ? preview.recipientAmount : 0,
        xofAmount: country === 'BJ' ? preview.recipientAmount : 0,
        fxRate: preview.fxRate,
        state: 'awaiting_payment_method',
    };

    await setCrossBorderSession(user.id, updatedSession);

    if (country === 'KE') {
        await _sendKePreview({
            businessPhoneNumberId,
            userPhoneNumber,
            recipientName: session.recipientName,
            recipientPhone: session.recipientPhone,
            networkLabel,
            networkWasAssumed: false,
            ngnAmount: preview.totalNgn,
            kesAmount: preview.recipientAmount,
            fxRate: preview.fxRate,
            kesDestinationType: session.kesDestinationType,
            accountReference: session.accountReference,
        });
        return;
    }

    if (country === 'UG') {
        await _sendUgPreview({
            ngnAmount: preview.totalNgn,
            ugxAmount: preview.recipientAmount,
            fxRate: preview.fxRate,
            userPhoneNumber,
            businessPhoneNumberId,
            recipientName: session.recipientName,
            recipientPhone: session.recipientPhone,
            networkLabel,
        });
        return;
    }

    if (country === 'RW') {
        await _sendRwPreview({
            businessPhoneNumberId,
            userPhoneNumber,
            recipientName: session.recipientName,
            recipientPhone: session.recipientPhone,
            networkLabel,
            ngnAmount: preview.totalNgn,
            rwfAmount: preview.recipientAmount,
            fxRate: preview.fxRate,
        });
        return;
    }

    if (country === 'BJ') {
        await _sendBjPreview({
            businessPhoneNumberId,
            userPhoneNumber,
            recipientName: session.recipientName,
            recipientPhone: session.recipientPhone,
            networkLabel,
            ngnAmount: preview.totalNgn,
            xofAmount: preview.recipientAmount,
            fxRate: preview.fxRate,
        });
        return;
    }

    await _sendGhPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName: session.recipientName,
        recipientPhone: session.recipientPhone,
        networkLabel,
        ngnAmount: preview.totalNgn,
        ghsAmount: preview.recipientAmount,
        fxRate: preview.fxRate,
    });
    return;
}

export async function handleCrossBorderBankSelect(params: {
    bankCode: string;
    bankName: string;
    user: UserV2Record;
    phoneParams: PhoneNumberParams;
}): Promise<void> {
    const { bankCode, bankName, phoneParams, user } = params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    const session = await getCrossBorderSession(user.id);

    if (!session || session.state !== 'awaiting_bank') {
        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(
                userPhoneNumber,
                'Your session has expired. Please start the transfer again.'
            )
        );
        return;
    }

    const ngnAmount =
        session.ngnAmount > 0
            ? session.ngnAmount
            : session.zarAmount > 0
              ? (async () => {
                    const r = await getCrossBorderFxPreview('ZA', 1);
                    return session.zarAmount / r.fxRate;
                })()
              : Promise.resolve(0);

    const resolvedNgn = await (typeof ngnAmount === 'number'
        ? Promise.resolve(ngnAmount)
        : ngnAmount);

    if (!resolvedNgn) {
        await clearCrossBorderSession(user.id);
        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(
                userPhoneNumber,
                'Session error. Please start the transfer again.'
            )
        );
        return;
    }

    // Use the account holder name from the session (provided by the user earlier).
    const resolvedAccountName = session.recipientName ?? '';

    const preview = await getCrossBorderFxPreview('ZA', resolvedNgn);

    const updatedSession: CrossBorderSessionData = {
        ...session,
        recipientBankCode: bankCode,
        recipientBankName: bankName,
        recipientName: resolvedAccountName,
        ngnAmount: resolvedNgn,
        zarAmount: preview.recipientAmount,
        fxRate: preview.fxRate,
        state: 'awaiting_payment_method',
    };
    await setCrossBorderSession(user.id, updatedSession);

    await _sendZaPreview({
        businessPhoneNumberId,
        userPhoneNumber,
        recipientName: resolvedAccountName,
        recipientBankAccount: session.recipientBankAccount ?? '',
        bankName,
        ngnAmount: preview.totalNgn,
        zarAmount: preview.recipientAmount,
        fxRate: preview.fxRate,
    });
}

/**
 * Handles a plain-text reply when the user has a pending cross-border session.
 * Returns true if the input was handled, false if it should fall through to normal processing.
 */
export async function handleCrossBorderNetworkTextInput(params: {
    textInput: string;
    user: UserV2Record;
    phoneParams: PhoneNumberParams;
}): Promise<boolean> {
    const { textInput, phoneParams, user } = params;
    const { userPhoneNumber, businessPhoneNumberId } = phoneParams;

    const session = await getCrossBorderSession(user.id);
    if (!session) return false;

    const lower = textInput.toLowerCase().trim();

    // Let bot commands pass through to normal processing
    if (lower.startsWith('/')) return false;

    if (session.state === 'awaiting_momo_confirmation') {
        if (lower === 'cancel') {
            await clearCrossBorderSession(user.id);
            await WhatsAppBotService.sendWhatsappMessage(
                businessPhoneNumberId,
                MessageGenerators.generateTextMessage(userPhoneNumber, '❌ Payment cancelled.')
            );
            return true;
        }

        if (lower === 'yes') {
            await clearCrossBorderSession(user.id);
            const { handleMobileMoneyPayPrompt, getPendingPayAssetSelection } =
                await import('@/app/pay/messaging-utils');
            const country = session.recipientCountry;
            const isZaSession = country === 'ZA';
            const isKeSession = country === 'KE';
            const isGbSession = country === 'GB';

            const fiatAmount = isZaSession
                ? session.zarAmount
                : isKeSession
                  ? session.kesAmount
                  : session.recipientCountry === 'RW'
                    ? (session.rwfAmount ?? 0)
                    : session.recipientCountry === 'UG'
                      ? (session.ugxAmount ?? 0)
                      : session.recipientCountry === 'BJ'
                        ? (session.xofAmount ?? 0)
                        : session.recipientCountry === 'GB'
                          ? (session.gbpAmount ?? 0)
                          : session.ghsAmount;
            const fiatCurrency = (
                isZaSession
                    ? 'ZAR'
                    : isKeSession
                      ? 'KES'
                      : session.recipientCountry === 'RW'
                        ? 'RWF'
                        : session.recipientCountry === 'UG'
                          ? 'UGX'
                          : session.recipientCountry === 'BJ'
                            ? 'XOF'
                            : session.recipientCountry === 'GB'
                              ? 'GBP'
                              : 'GHS'
            ) as 'NGN' | 'GHS' | 'KES' | 'RWF' | 'ZAR' | 'UGX' | 'XOF' | 'GBP';

            const result = await handleMobileMoneyPayPrompt({
                whatsappParams: phoneParams,
                user: params.user,
                args: {
                    fiatAmount,
                    cryptoSourceAmount: null,
                    beneficiaryRef: null,
                    fiatCurrency,
                    destinationIdentifier: isZaSession
                        ? (session.recipientBankAccount ?? '')
                        : session.recipientCountry === 'GB'
                          ? (session.recipientBankAccount ?? '')
                          : session.recipientPhone,
                    providerOrBankName: isZaSession
                        ? `${session.recipientBankName ?? ''}|${session.recipientBankCode ?? ''}`
                        : session.recipientCountry === 'GB'
                          ? (session.recipientBankName ?? null)
                          : (session.networkLabel ?? null),
                    recipientName: session.recipientName,
                    hasConfirmedPayment: true,
                    selectedAsset: null,
                    selectedAssetIndex: null,
                    sortCode:
                        session.recipientCountry === 'GB'
                            ? (session.recipientSortCode ?? null)
                            : null,
                    kesDestinationType: session.kesDestinationType ?? null,
                    accountReference: session.accountReference ?? null,
                    sourceAmountCurrency: null,
                },
            });
            if (result.botResponseMessage) {
                await WhatsAppBotService.sendWhatsappMessage(
                    businessPhoneNumberId,
                    result.botResponseMessage
                );
            }
            return true;
        }

        // Unrecognised input while awaiting confirmation
        await WhatsAppBotService.sendWhatsappMessage(
            businessPhoneNumberId,
            MessageGenerators.generateTextMessage(
                userPhoneNumber,
                'Reply *"Yes"* to confirm the payment or *"Cancel"* to cancel.'
            )
        );
        return true;
    }

    if (session.state === 'awaiting_network') {
        if (lower === 'cancel') {
            await clearCrossBorderSession(user.id);
            await WhatsAppBotService.sendWhatsappMessage(
                businessPhoneNumberId,
                MessageGenerators.generateTextMessage(userPhoneNumber, '❌ Transfer cancelled.')
            );
            return true;
        }

        const providers =
            session.recipientCountry === 'KE'
                ? KE_MOMO_PROVIDERS
                : session.recipientCountry === 'RW'
                  ? RW_MOMO_PROVIDERS
                  : session.recipientCountry === 'UG'
                    ? UG_MOMO_PROVIDERS
                    : session.recipientCountry === 'BJ'
                      ? BJ_MOMO_PROVIDERS
                      : GH_MOMO_PROVIDERS;

        const match = providers.find(
            (p) => p.name.toLowerCase().includes(lower) || lower.includes(p.name.toLowerCase())
        );

        if (!match) {
            await WhatsAppBotService.sendWhatsappMessage(
                businessPhoneNumberId,
                MessageGenerators.generateTextMessage(
                    userPhoneNumber,
                    [
                        `❓ "${textInput}" is not a supported provider.`,
                        ``,
                        `📋 Please choose from:`,
                        ...providers.map((p) => `- ${p.name}`),
                    ].join('\n')
                )
            );
            return true;
        }

        await handleCrossborNetworkSelect({
            networkSlug: match.slug,
            networkLabel: match.name,
            user: params.user,
            phoneParams,
        });
        return true;
    }

    if (session.state === 'awaiting_bank') {
        if (lower === 'cancel') {
            await clearCrossBorderSession(user.id);
            await WhatsAppBotService.sendWhatsappMessage(
                businessPhoneNumberId,
                MessageGenerators.generateTextMessage(userPhoneNumber, '❌ Transfer cancelled.')
            );
            return true;
        }

        const banks = session.zaBanks?.length ? session.zaBanks : await _fetchZaBanks();
        const result = await _resolveZaBank(banks, textInput);

        if (result.type === 'ambiguous') {
            // Narrow the cached bank list to the candidates so the next reply
            // is matched only within this disambiguation set.
            await setCrossBorderSession(user.id, {
                ...session,
                zaBanks: result.candidates,
            });
            await WhatsAppBotService.sendWhatsappMessage(
                businessPhoneNumberId,
                MessageGenerators.generateTextMessage(
                    userPhoneNumber,
                    [
                        `🔍 Multiple banks match "${textInput}". Which one did you mean?`,
                        ``,
                        ...result.candidates.map((b) => `- ${b.name}`),
                    ].join('\n')
                )
            );
            return true;
        }

        if (result.type === 'not_found') {
            await WhatsAppBotService.sendWhatsappMessage(
                businessPhoneNumberId,
                MessageGenerators.generateTextMessage(
                    userPhoneNumber,
                    `❓ I couldn't find a bank matching "${textInput}". Please check the spelling or try the full name (e.g. "FNB", "Capitec Bank", "Standard Bank").`
                )
            );
            return true;
        }

        await handleCrossBorderBankSelect({
            bankCode: result.bank.networkId,
            bankName: result.bank.name,
            user: params.user,
            phoneParams,
        });
        return true;
    }

    return false;
}
