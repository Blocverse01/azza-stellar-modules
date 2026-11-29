import { BlockradarWebhookPayload } from '@/app/Blockradar/schema';
import { AllSupportedBlockchains } from '@/resources/web3/core/blockchains';
import crypto from 'node:crypto';

type WebhookFor<Event extends BlockradarWebhookPayload['event']> = Extract<
    BlockradarWebhookPayload,
    { event: Event }
>;

type BlockradarMasterWalletWebhookServiceParams = {
    handleDepositSuccess: (
        data: WebhookFor<'deposit.success'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleWithdrawalSuccess: (
        data: WebhookFor<'withdraw.success'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleWithdrawalFailed: (
        data: WebhookFor<'withdraw.failed'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleWithdrawalCancelled?: (
        data: WebhookFor<'withdraw.cancelled'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleSwapSuccess: (
        data: WebhookFor<'swap.success'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleSwapFailed: (
        data: WebhookFor<'swap.failed'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleSignedSuccess?: (
        data: WebhookFor<'signed.success'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
    handleSignedFailed?: (
        data: WebhookFor<'signed.failed'>,
        network: AllSupportedBlockchains
    ) => Promise<void>;
};

class BlockradarMasterWalletWebhookService {
    private readonly handleDepositSuccess: BlockradarMasterWalletWebhookServiceParams['handleDepositSuccess'];
    private readonly handleWithdrawalSuccess: BlockradarMasterWalletWebhookServiceParams['handleWithdrawalSuccess'];
    private readonly handleWithdrawalFailed: BlockradarMasterWalletWebhookServiceParams['handleWithdrawalFailed'];
    private readonly handleWithdrawalCancelled?: BlockradarMasterWalletWebhookServiceParams['handleWithdrawalCancelled'];
    private readonly handleSwapSuccess: BlockradarMasterWalletWebhookServiceParams['handleSwapSuccess'];
    private readonly handleSwapFailed: BlockradarMasterWalletWebhookServiceParams['handleSwapFailed'];
    private readonly handleSignedSuccess?: BlockradarMasterWalletWebhookServiceParams['handleSignedSuccess'];
    private readonly handleSignedFailed?: BlockradarMasterWalletWebhookServiceParams['handleSignedFailed'];

    constructor(params: BlockradarMasterWalletWebhookServiceParams) {
        this.handleDepositSuccess = params.handleDepositSuccess;
        this.handleWithdrawalSuccess = params.handleWithdrawalSuccess;
        this.handleWithdrawalFailed = params.handleWithdrawalFailed;
        this.handleWithdrawalCancelled = params.handleWithdrawalCancelled;
        this.handleSwapSuccess = params.handleSwapSuccess;
        this.handleSwapFailed = params.handleSwapFailed;
        this.handleSignedSuccess = params.handleSignedSuccess;
        this.handleSignedFailed = params.handleSignedFailed;
    }

    public verifyWebhookSignature(params: {
        signatureHeader: string;
        payload: string;
        masterWalletApiKey: string;
    }): boolean {
        const { signatureHeader, payload, masterWalletApiKey } = params;
        const hash = crypto.createHmac('sha512', masterWalletApiKey).update(payload).digest('hex');
        const expected = Buffer.from(hash.toLowerCase());
        const provided = Buffer.from(signatureHeader.toLowerCase());
        return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
    }

    public async handleWebhook(
        payload: BlockradarWebhookPayload,
        network: AllSupportedBlockchains
    ): Promise<void> {
        if (payload.event === 'deposit.success') {
            await this.handleDepositSuccess(payload, network);
            return;
        }
        if (payload.event === 'withdraw.success') {
            await this.handleWithdrawalSuccess(payload, network);
            return;
        }
        if (payload.event === 'withdraw.failed') {
            await this.handleWithdrawalFailed(payload, network);
            return;
        }
        if (payload.event === 'withdraw.cancelled') {
            await this.handleWithdrawalCancelled?.(payload, network);
            return;
        }
        if (payload.event === 'swap.success') {
            await this.handleSwapSuccess(payload, network);
            return;
        }
        if (payload.event === 'swap.failed') {
            await this.handleSwapFailed(payload, network);
            return;
        }
        if (payload.event === 'signed.success') {
            await this.handleSignedSuccess?.(payload, network);
            return;
        }
        if (payload.event === 'signed.failed') {
            await this.handleSignedFailed?.(payload, network);
        }
    }
}

export default BlockradarMasterWalletWebhookService;
