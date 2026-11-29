import { getMasterWalletClient } from '@/app/AzzaWalletManager/providers/blockradar/resources/master-wallet-clients';
import { isHyperFxDeposit, processHyperFxAutoOfframp } from '@/fx/hyper-fx/HyperFxDepositHandler';
import { EvmNetworkConfig } from '@/resources/web3/evm/evm.config';
import BlockradarMasterWalletWebhookService from '@/app/Blockradar/BlockradarMasterWalletWebhookService';
import { getChainCashbackConfig } from '@/app/campaigns/cashbacks/config';
import {
    isCashBackEnabledChain,
    sendDepositMessageWithBanner,
} from '@/app/campaigns/cashbacks/utils';
import { RewardType, RewardTypesConfig } from '@/app/campaigns/festival-rewards';
import { getCryptoPayoutRecord, updateCryptoPayoutRecord } from '@/app/crypto-payouts-v2/utils';
import {
    bookRevenueQuietly,
    isSolanaNetwork,
    recordLeakFinding,
    snapshotFromCryptoPayout,
    solanaFindingFromSecondHash,
    todayLagosDate,
} from '@/fx/revenue-ledger';
import { processBlockRadarOnRampDeposit } from '@/app/FiatRamp/alternatives/blockradar-onramp';
import { ProcessorId } from '@/app/FiatRamp/config';
import { processOfframpRequestInBackground } from '@/app/FiatRamp/entrypoint';
import { OnrampTransactionRecord, transactionStatusSchema } from '@/app/FiatRamp/fiatRampSchema';
import FiatRampService from '@/app/FiatRamp/FiatRampService';
import { sendTechnicalIssueAlert } from '@/app/support/whatsapp';
import {
    settleSwapDebitFailed,
    settleSwapDebitSucceeded,
    settleSwapFailed,
    settleSwapSucceeded,
} from '@/app/swap/webhooks';
import SwapService from '@/app/swap/service';
import { addFeeCollectionJobToQueue } from '@/app/transaction-fees/background-processing';
import { getTransactionFeeLogById } from '@/app/transaction-fees/utils';
import P2pAgentService from '@/app/User/P2pAgent/P2pAgentService';
import { addP2pAgentTransactionTrackerJobToQueue } from '@/app/User/P2pAgent/queue-utils';
import MessageGenerators from '@/app/WhatsAppBot/MessageGenerators';
import WhatsAppBotService from '@/app/WhatsAppBot/WhatsAppBotService';
import { manageAssetActions } from '@/app/WhatsAppBot/WhatsAppBotType';
import {
    CRYPTO_DEBIT_CONFIRMED_MESSAGE,
    notifyCryptoDebitStatus,
} from '@/background-processing/crypto-debit-user-status';
import { OfframpQueueFlowSchemaV2 } from '@/background-processing/schema';
import { getAssetConfigByTokenAddress, getAssetConfigOrThrow } from '@/config/whatsAppBot';
import env from '@/constants/env';
import {
    AGENT_PAYOUT,
    AGENT_PAYOUT_PREFIX,
    BASE_CNGN_MEDIA_LINK,
    CASHBACK_REFERENCE_PREFIX,
    CRYPTO_PAYOUT_REFERENCE_PREFIX,
    FEE_COLLECTION_REFERENCE_PREFIX,
    INCENTIVE_CLAIM_PAYOUT_REASON,
    MEGAPOT_WW_PAYOUT_REASON,
    OFFRAMP,
    OFFRAMP_WITHDRAW_REFERENCE_PREFIX,
    PIZZA_CAMPAIGN_PAYMENT_SUFFIX,
    WITHDRAWAL_REFERENCE_PREFIX,
} from '@/constants/strings';
import { db } from '@/db/drizzle';
import { Effect } from 'effect';
import { ClaimsService } from '@/fx/incentives/claims/ClaimsService';
import { claimsRuntime } from '@/fx/incentives/claims/integration';
import { onrampTransaction as onrampTransactionTable } from '@/db/schema/onramp';
import { offrampAwaitingCryptoDebit, transactionFeeLogs } from '@/db/schema/fiat-payout';
import { hyperFxTransactions } from '@/db/schema/hyper-fx';
import { p2PAgentPayouts } from '@/db/schema/p2p-agent';
import { and, eq, isNull, ne, or } from 'drizzle-orm';
import logger from '@/resources/logger/logtail';
import {
    generateBusinessDepositMessage,
    generateReceivedTokenMessage,
} from '@/resources/utils/bot-message-utils';
import { identifyPaymentProvider } from '@/resources/utils/payment-provider-identifier.';
import { getTransactionExplorerUrl } from '@/resources/web3/core/explorerUrls';
import userServiceV2 from '@/runtime/user';
import azzaWalletManager from '@/runtime/wallet';
import { walletActivationService } from '@/app/WalletManagement/WalletActivationService';
import { businessTransactionSchema } from '@/app/User/BusinessAccount/BusinessAccountSchema';
import { metadataSchema } from '@/app/Blockradar/schema';
import { handleBusinessAccountDeposit } from '@/app/User/BusinessAccount/BusinessAccountService';
import { prettifyNumber } from '@/resources/utils/currency';
import {
    acknowledgeWithdrawalNotification,
    handleProviderEvent as handleSavingsProviderEvent,
} from '@/fx/savings';
import {
    SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX,
    SAVINGS_STAKE_REFERENCE_PREFIX,
    SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX,
    SAVINGS_UNSTAKE_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_FEE_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX,
    SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX,
} from '@/constants/strings';

const notifySavingsDepositFailure = async (failure: {
    userId: string;
    text: string;
    supportAlert: string;
}) => {
    const phoneNumber = await userServiceV2.getUserPhoneNumber(failure.userId);
    await WhatsAppBotService.sendWhatsappMessage(
        env.WA_PHONE_NUMBER_ID,
        MessageGenerators.generateTextMessage(phoneNumber, failure.text)
    );
    await sendTechnicalIssueAlert(failure.supportAlert, env.WA_PHONE_NUMBER_ID);
};

const blockradarWebhookService = new BlockradarMasterWalletWebhookService({
    // Todo: Move handler implementation to appropriate service
    handleDepositSuccess: async (data, network) => {
        try {
            const { maybeIngestWwBlockradarDeposit } =
                await import('@/fx/megapot-ww/receipt-ingest');
            await maybeIngestWwBlockradarDeposit(data.data);
        } catch (error) {
            logger.error('WW receipt ingest failed', { error, hash: data.data.hash });
        }

        const blockradarAsset = data.data.asset;

        const platformAssetConfig = azzaWalletManager.searchAssets({
            tokenName: blockradarAsset.symbol,
            network,
        })[0];

        const amount = data.data.amount;
        const senderAddress = data.data.senderAddress;
        const recipientAddress = data.data.recipientAddress;
        const transactionHash = data.data.hash;

        const userWalletConfig =
            await userServiceV2.getUserBlockradarWalletByAddress(recipientAddress);

        if (data.data.reference.startsWith('auto-funding-') && !userWalletConfig) {
            const virtualAccount = data.data.virtualAccount;

            if (!virtualAccount) {
                throw new Error('Missing virtualAccount in webhook payload');
            }

            const accountNumber = virtualAccount.accountNumber;
            const accountName = virtualAccount.accountName;
            const bankName = virtualAccount.bankName;

            await processBlockRadarOnRampDeposit({
                amount,
                accountNumber,
                accountName,
                bankName,
            });

            return;
        }

        if (!userWalletConfig) {
            return;
        }

        const [newBalance, walletUser] = await Promise.all([
            azzaWalletManager.getAssetBalance({
                userId: userWalletConfig.userId!,
                assetId: platformAssetConfig.listItemId,
            }),
            userServiceV2.getUserById(userWalletConfig.userId!),
        ]);

        void walletActivationService
            .updateLastTransaction(userWalletConfig.userId!, network)
            .catch((err) => {
                logger.error('Failed to update last_transaction_at on deposit', {
                    err,
                    userId: userWalletConfig.userId,
                    network,
                });
            });

        const assetConfig = newBalance.asset;

        const userPhoneNumber = walletUser?.primaryWhatsappPhoneNumber!;

        if (data.data.reference.startsWith('auto-funding-')) {
            const virtualAccount = data.data.virtualAccount;
            const metadata = data.data?.metadata;
            const usdAmount = data.data.amountUSD;
            const rateUSD = data.data.rateUSD;

            if (!virtualAccount) {
                throw new Error('Missing virtualAccount in webhook payload');
            }

            if (!metadata) {
                throw new Error('Missing senders info in webhook payload');
            }

            const parsedMetadata = metadataSchema.parse(metadata);
            const { senderBankName, senderAccountName, senderAccountNumber } =
                parsedMetadata.autoFunding;
            const { accountName, accountNumber, bankName, currency } = virtualAccount;

            await handleBusinessAccountDeposit({
                collectionAccountNumber: accountNumber,
                collectionAccountName: accountName,
                collectionBankName: bankName,
                senderAccountName: senderAccountName,
                senderAccountNumber: senderAccountNumber,
                senderBankName: senderBankName,
                senderCurrency: currency,
                localAmount: amount,
                usdAmount: usdAmount!,
                usdRate: rateUSD!,
                tokenSymbol: blockradarAsset.symbol,
                userId: walletUser?.id!,
                blockchainName: assetConfig.network,
                userPhoneNumber,
                referenceId: data.data.reference,
            });

            const _message = generateBusinessDepositMessage({
                senderAccountName,
                senderBankName,
                senderCurrency: currency,
                localAmount: prettifyNumber(parseFloat(amount.trim())),
                newTokenBalance: prettifyNumber(newBalance.balance),
            });

            await WhatsAppBotService.buildManageAssetsListItems({
                userPhoneNumber: userPhoneNumber,
                businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                message: _message,
                seeAllAsset: true,
                headerText: false,
            });

            return;
        }

        // HyperFX: chain-agnostic check for any EVM cNGN deposit from the P2P platform
        // Use token address lookup to confirm asset identity rather than trusting the symbol name
        const knownAssetConfig = getAssetConfigByTokenAddress(blockradarAsset.address);
        if (
            data.data.blockchain?.isEvmCompatible &&
            knownAssetConfig?.tokenName.toLowerCase() === 'cngn'
        ) {
            try {
                const isTestnet = data.data.network === 'testnet';
                const evmNetwork = assetConfig.network as EvmNetworkConfig['network'];
                const isFromHyperFx = await isHyperFxDeposit(
                    transactionHash,
                    evmNetwork,
                    isTestnet
                );
                if (isFromHyperFx) {
                    await processHyperFxAutoOfframp({
                        userId: userWalletConfig.userId!,
                        assetId: platformAssetConfig.listItemId,
                        tokenAddress: blockradarAsset.address,
                        blockchainNetwork: assetConfig.network,
                        recipientAddress,
                        amount,
                        amountUSD: data.data.amountUSD ?? '0',
                        transactionHash,
                        userPhoneNumber,
                    });
                    return;
                }
            } catch (error) {
                logger.error('HyperFX detection/processing failed', { error, transactionHash });
                // Fall through to normal deposit message
            }
        }

        let skipOrdinaryReceived = false;
        let autoSwapUsdcBound = false;
        try {
            const {
                maybeProcessNativeDepositAutoSwap,
                maybeSettleAutoSwapFromUsdcDeposit,
                sendAutoSwapSuccessMessage,
                shouldSkipOrdinaryDepositFollowUp,
            } = await import('@/fx/auto-swap');
            const autoSwap = await maybeProcessNativeDepositAutoSwap({
                userId: userWalletConfig.userId!,
                userPhoneNumber,
                tokenSymbol: knownAssetConfig?.tokenName ?? blockradarAsset.symbol,
                tokenAddress: blockradarAsset.address,
                blockchainNetwork: assetConfig.network,
                amount,
                amountUsd: data.data.amountUSD,
                transactionHash,
                reference: data.data.reference,
                isNative: blockradarAsset.isNative ?? undefined,
            });
            if (shouldSkipOrdinaryDepositFollowUp(autoSwap)) {
                return;
            }
            const usdcCredit = await maybeSettleAutoSwapFromUsdcDeposit({
                userId: userWalletConfig.userId!,
                tokenSymbol: knownAssetConfig?.tokenName ?? blockradarAsset.symbol,
                blockchainNetwork: assetConfig.network,
                amount,
                transactionHash,
                reference: data.data.reference,
                tokenAddress: blockradarAsset.address,
            });
            if (usdcCredit.text) {
                await sendAutoSwapSuccessMessage({
                    businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                    userPhoneNumber,
                    bodyText: usdcCredit.text,
                });
            }
            // Ordinary Received is skipped unless this call won the unique
            // credit-hash notice claim (or won complete on a claimed-but-
            // unsettled resume). Job-complete alone does not skip it.
            skipOrdinaryReceived = usdcCredit.skipOrdinaryReceived;
            autoSwapUsdcBound = usdcCredit.bound === true;
        } catch (error) {
            logger.error('Native deposit auto-swap processing failed', { error, transactionHash });
        }

        let cashoutConsumedDeposit = false;
        try {
            const { maybeProcessAutoCashout } = await import('@/fx/auto-cashout');
            const autoCashout = await maybeProcessAutoCashout({
                userId: userWalletConfig.userId!,
                userPhoneNumber,
                assetId: platformAssetConfig.listItemId,
                tokenAddress: blockradarAsset.address,
                tokenSymbol: knownAssetConfig?.tokenName ?? blockradarAsset.symbol,
                blockchainNetwork: assetConfig.network,
                recipientAddress,
                amount,
                transactionHash,
                depositCreatedAt:
                    'createdAt' in data.data
                        ? String((data.data as { createdAt?: string }).createdAt ?? '')
                        : null,
            });
            cashoutConsumedDeposit = Boolean(autoCashout?.swept || autoCashout?.duplicate);
            // Auto-swap USDC credits still send ordinary Received once even if
            // cashout sweeps. Unbound USDC + cashout keeps the prior skip.
            if (cashoutConsumedDeposit && !autoSwapUsdcBound) {
                return;
            }
        } catch (error) {
            logger.error('Auto-cashout processing failed', { error, transactionHash });
        }

        if (skipOrdinaryReceived) {
            return;
        }

        const message = generateReceivedTokenMessage({
            tokenAmount: prettifyNumber(parseFloat(amount.trim())),
            assetName: assetConfig.tokenName,
            assetNetwork: assetConfig.network,
            senderAddress: senderAddress,
            transactionHash: transactionHash,
            explorerUrl: getTransactionExplorerUrl(transactionHash, assetConfig.network),
            newTokenBalance: prettifyNumber(newBalance.balance),
        });

        try {
            const walletClient = getMasterWalletClient(network);
            const blockradarWithdrawTransaction = await walletClient.getTransactionByHash(
                transactionHash,
                'WITHDRAW'
            );
            if (blockradarWithdrawTransaction) {
                const reference = blockradarWithdrawTransaction.reference;
                const metadata = blockradarWithdrawTransaction.metadata;

                if (reference?.startsWith(AGENT_PAYOUT_PREFIX)) {
                    const transactionId = metadata?.transactionId as string;
                    const p2pAgentPayout =
                        await P2pAgentService.getP2pAgentPayoutById(transactionId);
                    if (p2pAgentPayout) {
                        await db
                            .update(p2PAgentPayouts)
                            .set({
                                processingStatus: transactionStatusSchema.parse('complete'),
                                fromWalletAddress: blockradarWithdrawTransaction.senderAddress,
                                transactionHash: blockradarWithdrawTransaction.hash,
                                cryptoTransactionId: blockradarWithdrawTransaction.id,
                            })
                            .where(eq(p2PAgentPayouts.id, p2pAgentPayout.id));
                    }

                    await WhatsAppBotService.sendWhatsappMessage(
                        env.WA_PHONE_NUMBER_ID,
                        MessageGenerators.generateTextMessage(
                            userPhoneNumber,
                            `🎉 Your withdrawal of *$${blockradarWithdrawTransaction.amount}* is complete! The funds have been deposited in USDC to your Base wallet address.`
                        )
                    );
                }

                if (
                    reference?.startsWith(CASHBACK_REFERENCE_PREFIX) &&
                    isCashBackEnabledChain(network)
                ) {
                    const cashbackConfig = getChainCashbackConfig(network);
                    await sendDepositMessageWithBanner(
                        message,
                        {
                            userPhoneNumber,
                            businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                        },
                        assetConfig.network.toLowerCase() === 'base' &&
                            blockradarAsset.symbol.toLowerCase() === 'cngn'
                            ? { link: BASE_CNGN_MEDIA_LINK }
                            : cashbackConfig.campaignBannerMedia
                    );
                    return;
                }

                const note = blockradarWithdrawTransaction.note;
                if (note?.trim() && Object.values(RewardType).includes(note.trim() as RewardType)) {
                    await sendDepositMessageWithBanner(
                        message,
                        {
                            userPhoneNumber,
                            businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                        },
                        {
                            link: RewardTypesConfig[note as RewardType].imageUrl,
                        }
                    );
                    return;
                }

                if (reference?.startsWith(CRYPTO_PAYOUT_REFERENCE_PREFIX)) {
                    const cryptoPayoutRecord = await getCryptoPayoutRecord(reference);
                    if (cryptoPayoutRecord?.triggerTransactionId) {
                        const [rawTx] = await db
                            .select({ channelId: onrampTransactionTable.channelId })
                            .from(onrampTransactionTable)
                            .where(
                                eq(
                                    onrampTransactionTable.sequenceId,
                                    cryptoPayoutRecord.triggerTransactionId
                                )
                            )
                            .limit(1);
                        if (rawTx?.channelId?.includes('static')) {
                            return;
                        }
                    }
                }
            }
        } catch (error) {
            console.log(error);
        }

        await WhatsAppBotService.buildManageAssetsListItems({
            userPhoneNumber: userPhoneNumber,
            businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
            message: message,
            seeAllAsset: true,
            headerText: false,
        });
    },
    handleWithdrawalSuccess: async (data, network) => {
        const metadata = data.data.metadata;
        const reference = data.data.reference;

        if (
            reference.startsWith(SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX) ||
            reference.startsWith(SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX) ||
            reference.startsWith(SAVINGS_WITHDRAWAL_FEE_REFERENCE_PREFIX) ||
            reference.startsWith(SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX)
        ) {
            const result = await handleSavingsProviderEvent({
                type: 'withdraw.success',
                reference,
                providerTransactionId: data.data.id,
                txHash: data.data.hash,
            });
            if (result.withdrawalNotification) {
                const phoneNumber = await userServiceV2.getUserPhoneNumber(
                    result.withdrawalNotification.userId
                );
                const amount =
                    result.withdrawalNotification.mode === 'full'
                        ? 'Your full Azza Savings balance'
                        : `${result.withdrawalNotification.amountUsdc} USDC`;
                const fee = result.withdrawalNotification.feeUsdc
                    ? ` Network fee charged: ${result.withdrawalNotification.feeUsdc} USDC.`
                    : '';
                await WhatsAppBotService.sendWhatsappMessage(
                    env.WA_PHONE_NUMBER_ID,
                    MessageGenerators.generateTextMessage(
                        phoneNumber,
                        `✅ ${amount} was withdrawn to your ${result.withdrawalNotification.destinationChain ?? 'Stellar'} wallet.${fee}`
                    )
                );
                await acknowledgeWithdrawalNotification(result.withdrawalNotification.withdrawalId);
            }
            return;
        }

        if (metadata?.serverBaseUrl && metadata.serverBaseUrl !== env.SERVER_BASE_URL) return;

        const reason = metadata?.reason;

        if (reference.startsWith('eth-accra-')) {
            const fromWallet = data.data.senderAddress;

            const walletRecord = await userServiceV2.getUserBlockradarWalletByAddress(fromWallet);

            if (!walletRecord?.userId) {
                return;
            }

            const userPhoneNumber = await userServiceV2.getUserPhoneNumber(walletRecord.userId);

            const xShareUrl = `https://twitter.com/intent/tweet?text=Giving%20to%20charity%20with%20Azza%20is%20so%20simple.%20I%20just%20donated%20using%20USDC%20on%20Base%20at%20ETHAccra!%20Who's%20ready%20to%20join%20me%20and%20make%20a%20difference?%20%F0%9F%92%99%F0%9F%9A%80%0A%0A%40useazza%20%40BasedWestAfrica%20%40ETHAccra`;
            const donationMessage = MessageGenerators.generateInteractiveCtaUrlButtonMessage({
                bodyText: `Your 1 Cedi made a difference 💙, tell the world about it!\n\nFeel free to add a selfie when sharing on X ✨`,
                ctaText: 'Share on X',
                ctaUrl: xShareUrl!,
                recipient: userPhoneNumber,
                headerImageUrl: 'https://i.postimg.cc/4xMX4N8h/azza-charityy-5.png',
                footerText: '',
            });

            await WhatsAppBotService.sendWhatsappMessage(env.WA_PHONE_NUMBER_ID, donationMessage);

            return;
        }

        if (reason === SwapService.SWAP_WITHDRAWAL_TX_REASON && data.data.hash) {
            await settleSwapDebitSucceeded({
                reference,
                hash: data.data.hash,
                gasMode: metadata?.gasMode,
                gaslessNetworkFee: metadata?.gaslessNetworkFee,
                businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
            });
            return;
        }

        if (reason === OFFRAMP) {
            const pendingOfframpId = reference
                .split(OFFRAMP_WITHDRAW_REFERENCE_PREFIX)[1]
                .replace(PIZZA_CAMPAIGN_PAYMENT_SUFFIX, '');
            const offrampRows = await db
                .select()
                .from(offrampAwaitingCryptoDebit)
                .where(eq(offrampAwaitingCryptoDebit.id, pendingOfframpId))
                .limit(1);
            const pendingOfframpRequest = offrampRows[0] ?? null;

            if (!pendingOfframpRequest) {
                throw new Error('Pending request not found!');
            }

            // MERGE GATE: Load and validate user BEFORE claiming SUCCESS.
            // If user is missing, we must NOT claim SUCCESS (would leave stuck debit).
            const assetConfig = getAssetConfigOrThrow(pendingOfframpRequest.assetId!);
            const user = await userServiceV2.getUserById(pendingOfframpRequest.ownerId!);

            if (!user) {
                logger.error(
                    'OFFRAMP withdraw.success: user not found — aborting without SUCCESS claim',
                    {
                        pendingOfframpId,
                        ownerId: pendingOfframpRequest.ownerId,
                        txHash: data.data.hash,
                    }
                );
                throw new Error('Invalid transaction owner ID');
            }

            // F1 CRITICAL: Atomic once-only claim. Concurrent webhook redeliveries race here;
            // only the first one that claims SUCCESS wins. The WHERE condition ensures we only
            // update if NOT already SUCCESS — if another webhook already claimed it, this
            // returns 0 rows and we abort without double-enqueuing fiat payout.
            const updateResult = await db
                .update(offrampAwaitingCryptoDebit)
                .set({
                    cryptoTransactionId: data.data.hash,
                    cryptoTransactionStatus: 'SUCCESS',
                })
                .where(
                    and(
                        eq(offrampAwaitingCryptoDebit.id, pendingOfframpId),
                        or(
                            isNull(offrampAwaitingCryptoDebit.cryptoTransactionStatus),
                            ne(offrampAwaitingCryptoDebit.cryptoTransactionStatus, 'SUCCESS')
                        )
                    )
                )
                .returning({ id: offrampAwaitingCryptoDebit.id });

            if (updateResult.length === 0) {
                // Another webhook already claimed SUCCESS — this is a redelivery, abort
                logger.warn(
                    'OFFRAMP withdraw.success webhook redelivery blocked — atomic claim failed',
                    {
                        pendingOfframpId,
                        existingStatus: pendingOfframpRequest.cryptoTransactionStatus,
                        incomingHash: data.data.hash,
                    }
                );
                return;
            }

            void notifyCryptoDebitStatus({
                suppressStatusMessages: pendingOfframpRequest.suppressStatusMessages,
                businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                userPhoneNumber: user.primaryWhatsappPhoneNumber,
                message: CRYPTO_DEBIT_CONFIRMED_MESSAGE,
            });

            await processOfframpRequestInBackground(
                OfframpQueueFlowSchemaV2.parse({
                    userId: pendingOfframpRequest.ownerId!,
                    conversionRate: pendingOfframpRequest.conversionRate,
                    localAmount: pendingOfframpRequest.localAmount!,
                    hotWalletAddress: pendingOfframpRequest.hotWalletAddress!,
                    transactionFeeUsd: pendingOfframpRequest.transactionFeeUsd!,
                    beneficiaryId: pendingOfframpRequest.beneficiaryId!,
                    ngnVasSettlementId: pendingOfframpRequest.ngnVasSettlementId ?? undefined,
                    usdAmount: pendingOfframpRequest.usdAmount!,
                    platformFeePercentage: pendingOfframpRequest.platformFeePercentage,
                    userWalletAddress: pendingOfframpRequest.fromWalletAddress!,
                    tokenAddress: assetConfig.tokenAddress,
                    tokenName: assetConfig.tokenName,
                    chainName: assetConfig.network.toUpperCase(),
                    txHash: data.data.hash,
                    tokenAmountDebited: pendingOfframpRequest.tokenAmountToDebit,
                    isAgentTransaction: pendingOfframpRequest.isAgentTransaction,
                    whatsappParams: {
                        businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
                        userPhoneNumber: user.primaryWhatsappPhoneNumber,
                    },
                    allowZeroFees: pendingOfframpRequest.allowZeroFees,
                    suppressStatusMessages: pendingOfframpRequest.suppressStatusMessages,
                })
            );

            // If this sweep was initiated by a HyperFX auto-offramp, advance its status
            const hyperFxTransactionId = metadata?.hyperFxTransactionId as string | undefined;
            if (hyperFxTransactionId) {
                await db
                    .update(hyperFxTransactions)
                    .set({ status: 'processing', sweepTransactionHash: data.data.hash })
                    .where(eq(hyperFxTransactions.id, hyperFxTransactionId));
            }

            const autoCashoutTransactionId = metadata?.autoCashoutTransactionId as
                | string
                | undefined;
            if (autoCashoutTransactionId) {
                const { markAutoCashoutProcessing } = await import('@/fx/auto-cashout');
                await markAutoCashoutProcessing({
                    autoCashoutTransactionId,
                    sweepTransactionHash: data.data.hash,
                });
            }

            return;
        }

        // §9 touchpoint 7 (implementation-spec §6.6, P3, claims-finance-engineer)
        // — incentives claim payout confirmation. Isolated reason (never a
        // reference-prefix match against an unrelated payout type's
        // handling) — see `fx/incentives/claims/CryptoPayoutPort.ts`'s file
        // header for why this claim payout never routes through the
        // `CRYPTO_PAYOUT_REFERENCE_PREFIX` branch below.
        if (reason === INCENTIVE_CLAIM_PAYOUT_REASON) {
            const claimId = metadata?.claimId as string | undefined;
            try {
                await claimsRuntime.runPromise(
                    Effect.gen(function* () {
                        const claimsService = yield* ClaimsService;
                        yield* claimsService.confirmSettlement(reference);
                    })
                );
            } catch (error) {
                logger.error('Failed to confirm incentives claim settlement', {
                    error,
                    reference,
                    claimId,
                    hash: data.data.hash,
                });
                await sendTechnicalIssueAlert(
                    `*Incentives Claim Settlement Alert*\n\nFailed to confirm settlement for an incentives claim payout — needs manual reconciliation.\n\nReference: ${reference}\nClaim ID: ${claimId ?? 'unknown'}\nTx Hash: ${data.data.hash}\n\nError: ${error instanceof Error ? error.message : String(error)}`,
                    env.WA_PHONE_NUMBER_ID
                );
            }
            return;
        }

        if (reason === MEGAPOT_WW_PAYOUT_REASON) {
            try {
                const { applyWwBlockradarPayoutEvent } = await import('@/fx/megapot-ww/webhook');
                await applyWwBlockradarPayoutEvent('withdraw.success', {
                    id: data.data.id,
                    reference,
                    hash: data.data.hash,
                    amount: data.data.amount,
                    recipientAddress: data.data.recipientAddress,
                    asset: data.data.asset,
                    metadata: metadata ?? null,
                });
            } catch (error) {
                logger.error('Failed to confirm Weekend Wager settlement', {
                    error,
                    reference,
                    hash: data.data.hash,
                });
                await sendTechnicalIssueAlert(
                    `*Weekend Wager Settlement Alert*\n\nFailed to confirm settlement for a WW payout — needs manual reconciliation.\n\nReference: ${reference}\nTx Hash: ${data.data.hash}\n\nError: ${error instanceof Error ? error.message : String(error)}`,
                    env.WA_PHONE_NUMBER_ID
                );
            }
            return;
        }

        if (reference.startsWith(WITHDRAWAL_REFERENCE_PREFIX)) {
            if (!data.data.metadata?.isFree) {
                await addFeeCollectionJobToQueue(reference);
            }

            if (metadata?.whatsappPhoneNumber && metadata?.businessPhoneNumberId) {
                const assetLabel = `${data.data.asset.symbol} (${network})`;
                const txHash = data.data.hash;
                const notificationMessage = txHash
                    ? MessageGenerators.generateInteractiveCtaUrlButtonMessage({
                          bodyText: `✅ Your transaction has been completed:\n\n🔀 Transfer ${data.data.amount} ${assetLabel} to ${data.data.recipientAddress}\n\n➡️ Transaction Hash: ${txHash}`,
                          ctaText: 'View In Explorer',
                          ctaUrl: getTransactionExplorerUrl(txHash, network),
                          recipient: metadata.whatsappPhoneNumber as string,
                          headerText: 'Transaction Completed',
                          footerText: 'Thank you for using Azza!',
                      })
                    : MessageGenerators.generateTextMessage(
                          metadata.whatsappPhoneNumber as string,
                          `✅ Your transaction has been completed:\n\n🔀 Transfer ${data.data.amount} ${assetLabel} to ${data.data.recipientAddress}`
                      );

                await WhatsAppBotService.sendWhatsappMessage(
                    metadata.businessPhoneNumberId as string,
                    notificationMessage
                );
            }

            return;
        }

        if (reference.startsWith(FEE_COLLECTION_REFERENCE_PREFIX)) {
            const transactionFeeLog = await getTransactionFeeLogById(reference);
            if (!transactionFeeLog) {
                return;
            }

            await db
                .update(transactionFeeLogs)
                .set({ status: 'collected', collectionTxHash: data.data.hash })
                .where(eq(transactionFeeLogs.id, transactionFeeLog.id))
                .execute();
            return;
        }

        if (reference.startsWith(CRYPTO_PAYOUT_REFERENCE_PREFIX)) {
            const cryptoPayoutRecord = await getCryptoPayoutRecord(reference);

            if (!cryptoPayoutRecord) return;

            const previousHash = cryptoPayoutRecord.payoutTransactionHash;
            const isUpdated = await updateCryptoPayoutRecord(reference, {
                payoutTransactionHash: data.data.hash,
                status: 'complete',
            });

            await bookRevenueQuietly(
                snapshotFromCryptoPayout({
                    id: cryptoPayoutRecord.id,
                    tokenSymbol: cryptoPayoutRecord.tokenSymbol,
                    blockchainNetwork: cryptoPayoutRecord.blockchainNetwork,
                    tokenAmount: cryptoPayoutRecord.tokenAmount,
                    payoutTransactionHash: data.data.hash,
                    createdAt: cryptoPayoutRecord.createdAt,
                    updatedAt: cryptoPayoutRecord.updatedAt,
                    payoutType: cryptoPayoutRecord.payoutType,
                })
            );
            if (
                previousHash &&
                previousHash !== data.data.hash &&
                isSolanaNetwork(cryptoPayoutRecord.blockchainNetwork)
            ) {
                try {
                    await recordLeakFinding(
                        solanaFindingFromSecondHash({
                            reconDate: todayLagosDate(),
                            sourceTxId: cryptoPayoutRecord.id,
                            previousHash,
                            nextHash: data.data.hash,
                            venue: cryptoPayoutRecord.tokenSymbol
                                ? `wallet:${cryptoPayoutRecord.tokenSymbol.toLowerCase()}`
                                : 'wallet',
                            asset: cryptoPayoutRecord.tokenSymbol,
                            usdAmount: cryptoPayoutRecord.tokenAmount,
                        })
                    );
                } catch (error) {
                    await logger.error('revenue_ledger: solana multi-send finding failed', {
                        sourceTxId: cryptoPayoutRecord.id,
                        error,
                    });
                }
            }

            if (isUpdated) {
                const providerName = identifyPaymentProvider(
                    cryptoPayoutRecord.triggerTransactionId
                ) as ProcessorId;

                let onRampTxn: OnrampTransactionRecord | null = null;

                if (providerName === 'yellowcard') {
                    onRampTxn = await FiatRampService.getOnrampTransaction(
                        cryptoPayoutRecord.triggerTransactionId
                    );
                }
                const possibleBlockradarAddress =
                    await userServiceV2.getUserBlockradarWalletByAddress(
                        data.data.recipientAddress
                    );

                if (!possibleBlockradarAddress && onRampTxn) {
                    const substituteDepositMessage = [
                        `${cryptoPayoutRecord.tokenAmount} ${cryptoPayoutRecord.tokenSymbol} on ${cryptoPayoutRecord.blockchainNetwork} has been sent to ${cryptoPayoutRecord.destinationWalletAddress}`,
                        `Here's the transaction ID: ${data.data.hash} to confirm on an explorer.`,
                        'You can also click on the link in the message to see confirm your crypto payment',
                    ].join('\n\n');

                    const user = await userServiceV2.getUserById(onRampTxn.ownerId);
                    if (!user) throw new Error('Invalid transaction owner ID');

                    const message = MessageGenerators.generateInteractiveCtaUrlButtonMessage({
                        recipient: user.primaryWhatsappPhoneNumber,
                        bodyText: substituteDepositMessage,
                        ctaUrl: getTransactionExplorerUrl(data.data.hash, network),
                        ctaText: 'View Transaction',
                        headerText: 'External Crypto Payout Successful!',
                        footerText: 'Thank you for choosing Azza',
                    });

                    await WhatsAppBotService.sendWhatsappMessage(env.WA_PHONE_NUMBER_ID, message);
                }

                const isAgentTransaction = !!onRampTxn?.isAgentTransaction;

                // Add agent transaction tracker job for reporting
                if (isAgentTransaction && onRampTxn) {
                    await addP2pAgentTransactionTrackerJobToQueue({
                        localAmount: onRampTxn.localAmount,
                        usdAmount: onRampTxn.usdAmount,
                        processingStatus: transactionStatusSchema.parse('complete'),
                        ownerId: onRampTxn.ownerId,
                        blockchainNetwork: onRampTxn.blockchainNetwork.toUpperCase(),
                        tokenSymbol: onRampTxn.tokenSymbol.toUpperCase(),
                        transactionType: 'onramp',
                        sequenceId: onRampTxn.sequenceId,
                        providerName: providerName,
                        localCurrencySymbol: onRampTxn.localCurrencySymbol,
                        country: onRampTxn.collectionCountry,
                        transactionFeeUsd: onRampTxn.transactionFeeUsd,
                    });
                }
            }
        }
    },
    handleWithdrawalFailed: async (data, network) => {
        const metadata = data.data.metadata;
        const reference = data.data.reference;

        if (
            reference.startsWith(SAVINGS_SOURCE_DEBIT_REFERENCE_PREFIX) ||
            reference.startsWith(SAVINGS_STELLAR_CREDIT_REFERENCE_PREFIX) ||
            reference.startsWith(SAVINGS_WITHDRAWAL_FEE_REFERENCE_PREFIX) ||
            reference.startsWith(SAVINGS_WITHDRAWAL_PAYOUT_REFERENCE_PREFIX)
        ) {
            const result = await handleSavingsProviderEvent({
                type: 'withdraw.failed',
                reference,
                providerTransactionId: data.data.id,
                txHash: data.data.hash,
                failureReason: data.data.note,
            });
            if (result.depositFailureNotification) {
                await notifySavingsDepositFailure(result.depositFailureNotification);
            }
            return;
        }

        if (metadata?.serverBaseUrl && metadata.serverBaseUrl !== env.SERVER_BASE_URL) return;

        const reason = metadata?.reason;

        if (reason === SwapService.SWAP_WITHDRAWAL_TX_REASON) {
            await settleSwapDebitFailed({
                reference,
                hash: data.data.hash,
                network,
                webhook: 'withdraw.failed',
                businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
            });
            return;
        }

        if (reason === OFFRAMP) {
            const pendingOfframpId = reference.split(OFFRAMP_WITHDRAW_REFERENCE_PREFIX)[1];
            const offrampFailedRows = await db
                .select()
                .from(offrampAwaitingCryptoDebit)
                .where(eq(offrampAwaitingCryptoDebit.id, pendingOfframpId))
                .limit(1);
            const pendingOfframpRequest = offrampFailedRows[0] ?? null;

            if (!pendingOfframpRequest) {
                throw new Error('Pending request not found!');
            }

            const user = await userServiceV2.getUserById(pendingOfframpRequest.ownerId!);

            if (!user) throw new Error('Invalid transaction owner ID');

            const liveTransactionData = await azzaWalletManager.getTransactionByHash(
                data.data.hash,
                network
            );

            if (liveTransactionData.id.toLowerCase() !== data.data.id.toLowerCase()) {
                const technicalSupportMessage = `Critical issue with mismatching transaction details (Webhook Tx !== Retrieved Tx).\n\nWebhook Transaction details:\nTransaction ID: ${data.data.id}\nBlockchain: ${network}\nHash: ${data.data.hash}\n\nRetrieved Transaction details:\nTransaction ID: ${liveTransactionData.id}\nBlockchain: ${network}\nHash: ${liveTransactionData.hash}\n\nPending Offramp ID: ${pendingOfframpId}`;

                await sendTechnicalIssueAlert(technicalSupportMessage, env.WA_PHONE_NUMBER_ID);

                return;
            }

            if (liveTransactionData.status === 'SUCCESS') {
                const technicalSupportMessage = `Offramp debit transaction was successful, but a withdraw.failed webhook was sent.\n\nTransaction details:\nTransaction ID: ${data.data.id}\nBlockchain: ${network}\nHash: ${data.data.hash}\nPending Offramp ID: ${pendingOfframpId}`;

                await sendTechnicalIssueAlert(technicalSupportMessage, env.WA_PHONE_NUMBER_ID);

                return;
            }

            await WhatsAppBotService.sendWhatsappMessage(
                env.WA_PHONE_NUMBER_ID,
                MessageGenerators.generateTextMessage(
                    user.primaryWhatsappPhoneNumber,
                    '❌ Crypto debit transaction failed!'
                )
            );

            await db
                .update(offrampAwaitingCryptoDebit)
                .set({
                    cryptoTransactionId: data.data.id,
                    cryptoTransactionStatus: liveTransactionData.status,
                })
                .where(eq(offrampAwaitingCryptoDebit.id, pendingOfframpRequest.id));

            return;
        }

        if (reason === AGENT_PAYOUT) {
            const pendingAgentPayoutId = reference.split(AGENT_PAYOUT_PREFIX)[1];
            const pendingAgentPayoutRequest =
                await P2pAgentService.getP2pAgentPayoutById(pendingAgentPayoutId);

            if (!pendingAgentPayoutRequest) {
                throw new Error('Agent Payout Pending request not found!');
            }

            const user = await userServiceV2.getUserById(pendingAgentPayoutRequest.ownerId!);

            if (!user) throw new Error('Invalid transaction owner ID');

            const liveTransactionData = await azzaWalletManager.getTransactionByHash(
                data.data.hash,
                network
            );

            if (liveTransactionData.id.toLowerCase() !== data.data.id.toLowerCase()) {
                const technicalSupportMessage = `Critical issue with mismatching transaction details (Webhook Tx !== Retrieved Tx).\n\nWebhook Transaction details:\nTransaction ID: ${data.data.id}\nBlockchain: ${network}\nHash: ${data.data.hash}\n\nRetrieved Transaction details:\nTransaction ID: ${liveTransactionData.id}\nBlockchain: ${network}\nHash: ${liveTransactionData.hash}\n\nPending Agent Payout ID: ${pendingAgentPayoutId}`;

                await sendTechnicalIssueAlert(technicalSupportMessage, env.WA_PHONE_NUMBER_ID);

                return;
            }

            if (liveTransactionData.status === 'SUCCESS') {
                const technicalSupportMessage = `Agent Payout debit transaction was successful, but a withdraw.failed webhook was sent.\n\nTransaction details:\nTransaction ID: ${data.data.id}\nBlockchain: ${network}\nHash: ${data.data.hash}\nPending Agent Payout ID: ${pendingAgentPayoutId}`;

                await sendTechnicalIssueAlert(technicalSupportMessage, env.WA_PHONE_NUMBER_ID);

                return;
            }

            await WhatsAppBotService.sendWhatsappMessage(
                env.WA_PHONE_NUMBER_ID,
                MessageGenerators.generateTextMessage(
                    user.primaryWhatsappPhoneNumber,
                    '❌ Crypto agent payout debit transaction failed!'
                )
            );

            await db
                .update(p2PAgentPayouts)
                .set({
                    cryptoTransactionId: data.data.id,
                    processingStatus: liveTransactionData.status.toLowerCase(),
                    fromWalletAddress: liveTransactionData.senderAddress,
                    transactionHash: liveTransactionData.hash,
                })
                .where(eq(p2PAgentPayouts.id, pendingAgentPayoutRequest.id));

            return;
        }

        // §9 touchpoint 7 — the R-28 failure half. Auto-rolls the claim to
        // the next window (never silently releases points) via the same
        // `ClaimsService.markPayoutFailed` `payout-worker.ts`'s own
        // synchronous initiation-failure path calls — this is the
        // asynchronous (on-chain) failure path, after `initiatePayout` had
        // already reported success.
        if (reason === INCENTIVE_CLAIM_PAYOUT_REASON) {
            const claimId = metadata?.claimId as string | undefined;
            if (!claimId) {
                logger.error('Incentives claim payout failure webhook missing claimId metadata', {
                    reference,
                });
                return;
            }
            try {
                await claimsRuntime.runPromise(
                    Effect.gen(function* () {
                        const claimsService = yield* ClaimsService;
                        yield* claimsService.markPayoutFailed(
                            claimId,
                            `Blockradar withdrawal.failed (reference ${reference}, tx ${data.data.hash ?? 'n/a'})`
                        );
                    })
                );
            } catch (error) {
                logger.error('Failed to auto-roll incentives claim after payout failure', {
                    error,
                    reference,
                    claimId,
                });
                await sendTechnicalIssueAlert(
                    `*Incentives Claim Payout Failure Alert*\n\nFailed to auto-roll claim ${claimId} after a Blockradar withdrawal.failed webhook — needs manual reconciliation (points must NOT be silently released, R-28).\n\nReference: ${reference}\n\nError: ${error instanceof Error ? error.message : String(error)}`,
                    env.WA_PHONE_NUMBER_ID
                );
            }
            return;
        }

        if (reason === MEGAPOT_WW_PAYOUT_REASON) {
            try {
                const { processWwPaymentPort } = await import('@/fx/megapot-ww/payments');
                const { applyWwBlockradarPayoutEvent } = await import('@/fx/megapot-ww/webhook');
                await applyWwBlockradarPayoutEvent(
                    'withdraw.failed',
                    {
                        id: data.data.id,
                        reference,
                        hash: data.data.hash,
                        amount: data.data.amount,
                        recipientAddress: data.data.recipientAddress,
                        asset: data.data.asset,
                        metadata: metadata ?? null,
                    },
                    { payments: processWwPaymentPort }
                );
            } catch (error) {
                logger.error('Failed to apply Weekend Wager failed settlement', {
                    error,
                    reference,
                });
                await sendTechnicalIssueAlert(
                    `*Weekend Wager Settlement Failure Alert*\n\nFailed to mark a WW payout as failed — needs manual reconciliation.\n\nReference: ${reference}\n\nError: ${error instanceof Error ? error.message : String(error)}`,
                    env.WA_PHONE_NUMBER_ID
                );
            }
            return;
        }

        if (reference.startsWith(WITHDRAWAL_REFERENCE_PREFIX) && metadata?.whatsappPhoneNumber) {
            const assetLabel = `${data.data.asset.symbol} (${network})`;
            await WhatsAppBotService.sendWhatsappMessage(
                metadata.businessPhoneNumberId as string,
                MessageGenerators.generateTextMessage(
                    metadata.whatsappPhoneNumber as string,
                    `❌ Your transaction failed:\n\n🔀 Transfer ${data.data.amount} ${assetLabel} to ${data.data.recipientAddress}\n\nPlease try again or contact support using /support.`
                )
            );
            return;
        }

        if (reference.startsWith(FEE_COLLECTION_REFERENCE_PREFIX)) {
            const transactionFeeLog = await getTransactionFeeLogById(reference);
            if (!transactionFeeLog) {
                return;
            }

            await db
                .update(transactionFeeLogs)
                .set({ status: 'collection_failed', collectionTxHash: data.data.hash })
                .where(eq(transactionFeeLogs.id, transactionFeeLog.id))
                .execute();
            return;
        }

        if (reference.startsWith(CRYPTO_PAYOUT_REFERENCE_PREFIX)) {
            const cryptoPayoutRecord = await getCryptoPayoutRecord(reference);
            if (!cryptoPayoutRecord) return;

            await updateCryptoPayoutRecord(reference, {
                payoutTransactionHash: data.data.hash,
                status: 'failed',
            });
        }
    },
    handleSwapSuccess: async (data, _network) => {
        if (
            data.data.metadata?.serverBaseUrl &&
            data.data.metadata.serverBaseUrl !== env.SERVER_BASE_URL
        )
            return;

        await settleSwapSucceeded({
            reference: data.data.reference,
            hash: data.data.hash,
            businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
            amount: data.data.amount,
            assetSymbol: data.data.asset?.symbol,
            tokenAddress:
                typeof data.data.asset?.address === 'string' ? data.data.asset.address : null,
        });
    },
    handleSwapFailed: async (data, _network) => {
        if (
            data.data.metadata?.serverBaseUrl &&
            data.data.metadata.serverBaseUrl !== env.SERVER_BASE_URL
        )
            return;

        await settleSwapFailed({
            reference: data.data.reference,
            hash: data.data.hash,
            businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
        });
    },
    handleSignedSuccess: async (data) => {
        if (
            !data.data.reference.startsWith(SAVINGS_STAKE_REFERENCE_PREFIX) &&
            !data.data.reference.startsWith(SAVINGS_UNSTAKE_REFERENCE_PREFIX) &&
            !data.data.reference.startsWith(SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX)
        )
            return;
        const result = await handleSavingsProviderEvent({
            type: 'signed.success',
            reference: data.data.reference,
            providerTransactionId: data.data.id,
            txHash: data.data.hash ?? null,
        });
        if (result.notification) {
            const phoneNumber = await userServiceV2.getUserPhoneNumber(result.notification.userId);
            await WhatsAppBotService.sendWhatsappMessage(
                env.WA_PHONE_NUMBER_ID,
                MessageGenerators.generateTextMessage(
                    phoneNumber,
                    `✅ ${result.notification.amountUsdc} USDC is now earning yield in Azza Savings.`
                )
            );
        }
        if (result.withdrawalNotification) {
            const phoneNumber = await userServiceV2.getUserPhoneNumber(
                result.withdrawalNotification.userId
            );
            const amount =
                result.withdrawalNotification.mode === 'full'
                    ? 'Your full Azza Savings balance'
                    : `${result.withdrawalNotification.amountUsdc} USDC`;
            await WhatsAppBotService.sendWhatsappMessage(
                env.WA_PHONE_NUMBER_ID,
                MessageGenerators.generateTextMessage(
                    phoneNumber,
                    `✅ ${amount} was withdrawn to your ${result.withdrawalNotification.destinationChain ?? 'Stellar'} wallet.`
                )
            );
            await acknowledgeWithdrawalNotification(result.withdrawalNotification.withdrawalId);
        }
        if (result.withdrawalFailureNotification) {
            const phoneNumber = await userServiceV2.getUserPhoneNumber(
                result.withdrawalFailureNotification.userId
            );
            await WhatsAppBotService.sendWhatsappMessage(
                env.WA_PHONE_NUMBER_ID,
                MessageGenerators.generateTextMessage(
                    phoneNumber,
                    result.withdrawalFailureNotification.text
                )
            );
            await acknowledgeWithdrawalNotification(
                result.withdrawalFailureNotification.withdrawalId
            );
            await sendTechnicalIssueAlert(
                `Azza Savings withdrawal ${result.withdrawalFailureNotification.withdrawalId} failed after provider submission`,
                env.WA_PHONE_NUMBER_ID
            );
        }
    },
    handleSignedFailed: async (data) => {
        if (
            !data.data.reference.startsWith(SAVINGS_STAKE_REFERENCE_PREFIX) &&
            !data.data.reference.startsWith(SAVINGS_UNSTAKE_REFERENCE_PREFIX) &&
            !data.data.reference.startsWith(SAVINGS_WITHDRAWAL_SWEEP_REFERENCE_PREFIX)
        )
            return;
        const result = await handleSavingsProviderEvent({
            type: 'signed.failed',
            reference: data.data.reference,
            providerTransactionId: data.data.id,
            txHash: data.data.hash ?? null,
            failureReason: data.data.reason,
        });
        if (result.depositFailureNotification) {
            await notifySavingsDepositFailure(result.depositFailureNotification);
        }
        if (result.withdrawalFailureNotification) {
            const phoneNumber = await userServiceV2.getUserPhoneNumber(
                result.withdrawalFailureNotification.userId
            );
            await WhatsAppBotService.sendWhatsappMessage(
                env.WA_PHONE_NUMBER_ID,
                MessageGenerators.generateTextMessage(
                    phoneNumber,
                    result.withdrawalFailureNotification.text
                )
            );
            await acknowledgeWithdrawalNotification(
                result.withdrawalFailureNotification.withdrawalId
            );
            await sendTechnicalIssueAlert(
                `Azza Savings withdrawal ${result.withdrawalFailureNotification.withdrawalId} failed after provider submission`,
                env.WA_PHONE_NUMBER_ID
            );
        }
    },
    handleWithdrawalCancelled: async (data, network) => {
        const metadata = data.data.metadata;
        const reference = data.data.reference;
        const reason =
            metadata && typeof metadata === 'object' && 'reason' in metadata
                ? String((metadata as { reason?: unknown }).reason ?? '')
                : '';
        if (reason === SwapService.SWAP_WITHDRAWAL_TX_REASON) {
            const serverBaseUrl = (metadata as { serverBaseUrl?: unknown } | null)?.serverBaseUrl;
            if (serverBaseUrl && serverBaseUrl !== env.SERVER_BASE_URL) return;
            await settleSwapDebitFailed({
                reference,
                hash: data.data.hash,
                network,
                webhook: 'withdraw.cancelled',
                businessPhoneNumberId: env.WA_PHONE_NUMBER_ID,
            });
            return;
        }
        if (reason !== MEGAPOT_WW_PAYOUT_REASON) return;
        const { processWwPaymentPort } = await import('@/fx/megapot-ww/payments');
        const { applyWwBlockradarPayoutEvent } = await import('@/fx/megapot-ww/webhook');
        await applyWwBlockradarPayoutEvent(
            'withdraw.cancelled',
            {
                id: data.data.id,
                reference,
                hash: data.data.hash,
                amount: data.data.amount,
                recipientAddress: data.data.recipientAddress,
                asset: data.data.asset,
                metadata: metadata ?? null,
            },
            { payments: processWwPaymentPort }
        );
    },
});

export default blockradarWebhookService;
