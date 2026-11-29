import { PaymentProcessorId } from '@/fx/fiat-payout/shared/types';

export const isBlockradarPayoutProvider = (
    provider: string | null | undefined
): provider is
    | PaymentProcessorId.BLOCKRADAR_USD
    | PaymentProcessorId.BLOCKRADAR_CAD
    | PaymentProcessorId.BLOCKRADAR_GBP =>
    provider === PaymentProcessorId.BLOCKRADAR_USD ||
    provider === PaymentProcessorId.BLOCKRADAR_CAD ||
    provider === PaymentProcessorId.BLOCKRADAR_GBP;

export const BENEFICIARY_PAYMENT_METHOD_DATA_KEY = 'blockradarPaymentMethodData';
export const BENEFICIARY_PAYMENT_METHOD_TYPE_KEY = 'blockradarPaymentMethodType';
export const BENEFICIARY_LOCKED_QUOTE_KEY = 'blockradarLockedQuote';
export const BENEFICIARY_NEEDS_FLOAT_TOPUP_KEY = 'blockradarNeedsFloatTopUp';
