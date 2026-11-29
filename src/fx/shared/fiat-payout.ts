/**
 * Result of transaction verification
 */
export interface TransactionVerificationResult {
    exists: boolean;
    providerTransactionId?: string;
    status?: 'processing' | 'complete' | 'failed';
    providerMessage?: string;
}
