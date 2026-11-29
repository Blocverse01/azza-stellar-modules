export interface BlendSupplyRequestInput {
    readonly stellarAddress: string;
    readonly amountUsdc: string;
}

export interface BlendWithdrawRequestInput {
    readonly stellarAddress: string;
    readonly mode: 'partial' | 'full';
    readonly amountUsdc?: string;
}

export interface AssembledBlendTransaction {
    readonly transactionXdr: string;
    readonly sourceAddress: string;
    readonly networkFeeXlm: string;
}

export type SavingsFundingRoute = 'stellar_direct' | 'inventory';
export type SavingsWithdrawalDestinationChain = 'Base' | 'Solana';

export interface StellarSigningInput {
    readonly addressId: string;
    readonly transactionXdr: string;
    readonly reference: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
}

export type StellarMasterSigningInput = Omit<StellarSigningInput, 'addressId'>;

export interface BlockradarSigningResponse {
    readonly id: string;
    readonly hash?: string | null;
    readonly status?: 'PENDING' | 'SUCCESS' | 'FAILED';
    readonly signedTransaction?: string | null;
}

export interface StellarSigningResult {
    readonly providerTransactionId: string;
    readonly txHash: string | null;
    readonly status: 'PENDING' | 'SUCCESS';
    readonly signedTransaction: string | null;
}

export type SavingsProviderEvent =
    | {
          readonly type: 'withdraw.success' | 'withdraw.failed';
          readonly reference: string;
          readonly providerTransactionId: string;
          readonly txHash: string | null;
          readonly failureReason?: string | null;
      }
    | {
          readonly type: 'signed.success' | 'signed.failed';
          readonly reference: string;
          readonly providerTransactionId: string;
          readonly txHash: string | null;
          readonly failureReason?: string | null;
      };

export type SavingsQueueStage =
    | 'source-debit'
    | 'readiness'
    | 'stellar-credit'
    | 'stake'
    | 'withdrawal-liquidity'
    | 'unstake'
    | 'withdrawal-fee'
    | 'withdrawal-sweep'
    | 'withdrawal-payout';
