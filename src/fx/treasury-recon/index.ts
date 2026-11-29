/**
 * Treasury Recon Module — SE-TR-6 / SE-TR-8 / SE-TR-10 / SE-TR-RAIL-1 / SE-TR-RAIL-HC-1 / SE-TR-RAIL-A2 / SE-TR-RAIL-3 / SE-TR-BR-1
 *
 * Daily treasury reconciliation for Azza Ops.
 * Feature-flagged: dogfood only, not official go-live.
 *
 * SE-TR-6: Event bucket mapping (cash_impacts vs fee/spread)
 * SE-TR-8: Dual-rail detector (≥2 successful sessions for same key)
 * SE-TR-10: Golden fixtures (double-payout + stuck create-and-fund)
 * SE-TR-RAIL-1: SafeHaven full transfer/statement pull + persist
 * SE-TR-RAIL-HC-1: HoneyCoin full transaction list pull + persist
 * SE-TR-RAIL-A2: PalmPay CSV statement ingest + persist
 * SE-TR-RAIL-3: Shared rail-statement matcher (hard / soft-propose / T+1 exceptions)
 * SE-TR-BR-1: Blockradar full wallet/address transaction pull + persist
 */

export * from './types';
export * from './constants';
export * from './event-mapper';
export * from './dual-rail';
export * from './stuck-caf';
export * from './rail-statement';
