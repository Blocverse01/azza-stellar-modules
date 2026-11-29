import { z } from 'zod';

const decimalString = z.string().regex(/^\d+(?:\.\d{1,7})?$/, 'Expected a positive decimal string');

export const PrepareDepositRequestSchema = z.object({
    userId: z.string().min(1),
    amountUsdc: decimalString.refine((value) => Number(value) > 0),
});

export const OperationRequestSchema = z.object({
    userId: z.string().min(1),
    operationId: z.string().uuid(),
});

export const BalanceRequestSchema = z.object({ userId: z.string().min(1) });

export const PrepareWithdrawalRequestSchema = z.object({
    userId: z.string().min(1),
    destinationChain: z.enum(['Base', 'Solana']),
    amountUsdc: decimalString
        .refine((value) => Number(value) > 0)
        .nullable()
        .optional(),
});

export const WithdrawalRequestSchema = z.object({
    userId: z.string().min(1),
    withdrawalId: z.string().uuid(),
});

export type PrepareDepositRequest = z.infer<typeof PrepareDepositRequestSchema>;
export type OperationRequest = z.infer<typeof OperationRequestSchema>;
export type BalanceRequest = z.infer<typeof BalanceRequestSchema>;
export type PrepareWithdrawalRequest = z.infer<typeof PrepareWithdrawalRequestSchema>;
export type WithdrawalRequest = z.infer<typeof WithdrawalRequestSchema>;
