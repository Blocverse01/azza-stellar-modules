import type { CountryCode } from 'libphonenumber-js/types';
import type { PayoutSender } from '@/fx/fiat-payout/shared/types';

export type CrossBorderPayoutRequest = {
    crossBorderTransactionId: string;
    idempotentKey: string;
    userId: string;
    amount: {
        local: number; // Amount in recipient currency (e.g. GHS)
        usd: number; // USD equivalent used for routing
    };
    currency: {
        local: string; // e.g. 'GHS'
    };
    beneficiary:
        | {
              type: 'mobile_money';
              firstName: string;
              lastName: string;
              mobileNumber: string;
              mobileProviderName: string; // e.g. 'MTN', 'Vodafone', 'Paybill', 'Till'
              kesDestination?: 'momo' | 'paybill' | 'till';
              businessNumber?: string;
              accountReference?: string;
              tillNumber?: string;
              accountName?: string;
          }
        | {
              type: 'bank';
              accountName: string;
              accountNumber: string;
              bankName: string;
              bankCode: string;
          };
    country: {
        code: CountryCode;
        currencyCode: string;
    };
    conversionRate: number; // USD→local rate (local units per 1 USD, e.g. GHS per USD)
    fees: {
        transactionFeeUsd: number;
        platformFeePercentage: number;
    };
    sender: PayoutSender;
    isAgentTransaction: boolean;
    /** Existing failed fiat payout to retry. Same id and idempotency key; never a second row. */
    reusePayoutTransactionId?: string;
};
