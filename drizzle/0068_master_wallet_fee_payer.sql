ALTER TABLE "savings"."savings_ledger" RENAME COLUMN "fee_payer_address_id" TO "fee_payer_wallet_id";--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" RENAME COLUMN "fee_payer_address_id" TO "fee_payer_wallet_id";--> statement-breakpoint
DROP TRIGGER "savings_ledger_protect_columns" ON "savings"."savings_ledger";--> statement-breakpoint
CREATE TRIGGER "savings_ledger_protect_columns" BEFORE UPDATE ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'account_id', 'amount_usdc', 'funding_route', 'source_chain', 'source_asset_id',
    'source_treasury_address_id', 'source_treasury_address', 'network_fee_amount',
    'network_fee_asset_id', 'estimated_blend_fee_xlm', 'estimated_fee_usdc', 'max_fee_usdc',
    'fee_payer_wallet_id', 'fee_payer_address', 'confirmation_expires_at', 'created_at'
);--> statement-breakpoint
DROP TRIGGER "savings_withdrawals_protect_columns" ON "savings"."savings_withdrawals";--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_protect_columns" BEFORE UPDATE ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'account_id', 'mode', 'amount_usdc', 'quoted_position_usdc',
    'estimated_network_fee_xlm', 'max_network_fee_xlm', 'estimated_fee_usdc', 'max_fee_usdc',
    'fee_payer_wallet_id', 'fee_payer_address', 'destination_chain', 'destination_address_id',
    'destination_address', 'stellar_treasury_address_id', 'stellar_treasury_address',
    'payout_treasury_address_id', 'payout_treasury_address', 'utilization_at_quote',
    'confirmation_expires_at', 'created_at'
);
