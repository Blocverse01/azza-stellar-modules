DROP INDEX "savings"."savings_withdrawals_one_inflight_per_account_key";--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawals_one_inflight_per_account_key" ON "savings"."savings_withdrawals" USING btree ("account_id") WHERE "savings"."savings_withdrawals"."status" NOT IN ('completed', 'cancelled', 'failed');
--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "estimated_blend_fee_xlm" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "estimated_fee_usdc" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "max_fee_usdc" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "fee_payer_address_id" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "fee_payer_address" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ALTER COLUMN "max_fee_usdc" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ALTER COLUMN "fee_payer_address_id" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ALTER COLUMN "fee_payer_address" DROP DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_ledger_status_transition"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_status text := OLD.status::text;
    next_status text := NEW.status::text;
BEGIN
    IF previous_status = next_status THEN RETURN NEW; END IF;
    IF NOT (
        (previous_status = 'awaiting_confirmation' AND next_status IN ('source_debit_pending', 'cancelled', 'failed')) OR
        (previous_status = 'source_debit_pending' AND (
            (OLD.funding_route = 'stellar_direct' AND next_status = 'address_preparation_pending') OR
            (OLD.funding_route = 'inventory' AND next_status = 'source_debited') OR
            next_status = 'failed'
        )) OR
        (previous_status = 'address_preparation_pending' AND next_status IN ('stake_pending', 'failed')) OR
        (previous_status = 'source_debited' AND next_status = 'stellar_credit_pending') OR
        (previous_status = 'stellar_credit_pending' AND next_status = 'stellar_credited') OR
        (previous_status = 'stellar_credited' AND next_status = 'stake_pending') OR
        (previous_status = 'stake_pending' AND next_status = 'active')
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation',
            MESSAGE = format('illegal savings ledger status transition: %s -> %s', previous_status, next_status);
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_withdrawal_status_transition"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_status text := OLD.status::text;
    next_status text := NEW.status::text;
BEGIN
    IF previous_status = next_status THEN RETURN NEW; END IF;
    IF previous_status = 'unstake_pending' AND next_status = 'liquidity_pending' AND NOT EXISTS (
        SELECT 1 FROM "savings"."savings_unstake_attempts"
        WHERE "operation_id" = NEW.id AND "status" = 'failed'
          AND "failure_reason" = 'Blend liquidity is temporarily unavailable'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation',
            MESSAGE = 'unstake may return to liquidity pending only after a recoverable liquidity failure';
    END IF;
    IF NOT (
        (previous_status = 'awaiting_confirmation' AND next_status IN ('liquidity_pending', 'cancelled')) OR
        (previous_status = 'liquidity_pending' AND next_status IN ('unstake_pending', 'cancelled', 'failed')) OR
        (previous_status = 'unstake_pending' AND next_status IN ('liquidity_pending', 'fee_collection_pending', 'failed')) OR
        (previous_status = 'fee_collection_pending' AND next_status = 'completed')
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation',
            MESSAGE = format('illegal savings withdrawal status transition: %s -> %s', previous_status, next_status);
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_fee_charge_assignment"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.charged_fee_usdc IS DISTINCT FROM NEW.charged_fee_usdc THEN
        IF NOT (OLD.charged_fee_usdc IS NULL AND NEW.charged_fee_usdc > 0) THEN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'charged USDC fee is immutable once assigned';
        END IF;
        IF TG_TABLE_NAME = 'savings_ledger' AND NOT (
            OLD.status::text = 'awaiting_confirmation' AND NEW.status::text = 'source_debit_pending'
        ) THEN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'deposit fee may be assigned only at confirmation';
        END IF;
        IF TG_TABLE_NAME = 'savings_withdrawals' AND NOT (
            OLD.status::text = 'unstake_pending' AND NEW.status::text = 'unstake_pending'
        ) THEN
            RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'withdrawal fee may be assigned only before submission';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER "savings_ledger_protect_columns" ON "savings"."savings_ledger";
--> statement-breakpoint
CREATE TRIGGER "savings_ledger_protect_columns" BEFORE UPDATE ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'account_id', 'amount_usdc', 'funding_route', 'source_chain', 'source_asset_id',
    'source_treasury_address_id', 'source_treasury_address', 'network_fee_amount',
    'network_fee_asset_id', 'estimated_blend_fee_xlm', 'estimated_fee_usdc', 'max_fee_usdc',
    'fee_payer_address_id', 'fee_payer_address', 'confirmation_expires_at', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_ledger_enforce_fee_charge" BEFORE UPDATE OF "charged_fee_usdc"
ON "savings"."savings_ledger" FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_fee_charge_assignment"();
--> statement-breakpoint
DROP TRIGGER "savings_withdrawals_protect_columns" ON "savings"."savings_withdrawals";
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_protect_columns" BEFORE UPDATE ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'account_id', 'mode', 'amount_usdc', 'quoted_position_usdc',
    'estimated_network_fee_xlm', 'max_network_fee_xlm', 'estimated_fee_usdc', 'max_fee_usdc',
    'fee_payer_address_id', 'fee_payer_address', 'utilization_at_quote',
    'confirmation_expires_at', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_enforce_fee_charge" BEFORE UPDATE OF "charged_fee_usdc"
ON "savings"."savings_withdrawals" FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_fee_charge_assignment"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_fee_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_withdrawal_fee_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_fee_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_withdrawal_fee_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'attempt_index', 'reference', 'amount_usdc', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_fee_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_withdrawal_fee_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
