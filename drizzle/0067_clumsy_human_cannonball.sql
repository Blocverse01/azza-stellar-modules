ALTER TYPE "savings"."savings_withdrawal_status" ADD VALUE 'stellar_sweep_pending' BEFORE 'completed';--> statement-breakpoint
ALTER TYPE "savings"."savings_withdrawal_status" ADD VALUE 'destination_payout_pending' BEFORE 'completed';--> statement-breakpoint
CREATE TABLE "savings"."savings_withdrawal_payout_attempts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"attempt_index" integer NOT NULL,
	"status" "savings"."savings_attempt_status" DEFAULT 'created' NOT NULL,
	"reference" text NOT NULL,
	"amount_usdc" numeric(20, 7) NOT NULL,
	"provider_transaction_id" text,
	"tx_hash" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_withdrawal_payout_attempt_index_check" CHECK ("savings"."savings_withdrawal_payout_attempts"."attempt_index" >= 0),
	CONSTRAINT "savings_withdrawal_payout_attempt_amount_check" CHECK ("savings"."savings_withdrawal_payout_attempts"."amount_usdc" > 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_withdrawal_reservations" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"destination_chain" text NOT NULL,
	"treasury_address_id" text NOT NULL,
	"amount_usdc" numeric(20, 7) NOT NULL,
	"status" "savings"."savings_reservation_status" DEFAULT 'reserved' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_withdrawal_reservations_chain_check" CHECK ("savings"."savings_withdrawal_reservations"."destination_chain" IN ('Base', 'Solana')),
	CONSTRAINT "savings_withdrawal_reservations_amount_positive_check" CHECK ("savings"."savings_withdrawal_reservations"."amount_usdc" > 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_withdrawal_sweep_attempts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"attempt_index" integer NOT NULL,
	"status" "savings"."savings_attempt_status" DEFAULT 'created' NOT NULL,
	"reference" text NOT NULL,
	"amount_usdc" numeric(20, 7) NOT NULL,
	"provider_transaction_id" text,
	"tx_hash" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_withdrawal_sweep_attempt_index_check" CHECK ("savings"."savings_withdrawal_sweep_attempts"."attempt_index" >= 0),
	CONSTRAINT "savings_withdrawal_sweep_attempt_amount_check" CHECK ("savings"."savings_withdrawal_sweep_attempts"."amount_usdc" > 0)
);
--> statement-breakpoint
DROP INDEX "savings"."savings_withdrawals_one_inflight_per_account_key";--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "destination_chain" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "destination_address_id" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "destination_address" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "stellar_treasury_address_id" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "stellar_treasury_address" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "payout_treasury_address_id" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "payout_treasury_address" text;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "payout_amount_usdc" numeric(20, 7);--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawal_payout_attempts" ADD CONSTRAINT "savings_withdrawal_payout_attempts_operation_id_savings_withdrawals_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_withdrawals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawal_reservations" ADD CONSTRAINT "savings_withdrawal_reservations_operation_id_savings_withdrawals_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_withdrawals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawal_sweep_attempts" ADD CONSTRAINT "savings_withdrawal_sweep_attempts_operation_id_savings_withdrawals_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_withdrawals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_payout_attempt_operation_key" ON "savings"."savings_withdrawal_payout_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_payout_attempt_reference_key" ON "savings"."savings_withdrawal_payout_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_withdrawal_payout_attempt_status_idx" ON "savings"."savings_withdrawal_payout_attempts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_reservations_operation_key" ON "savings"."savings_withdrawal_reservations" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "savings_withdrawal_reservations_status_expiry_idx" ON "savings"."savings_withdrawal_reservations" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_sweep_attempt_operation_key" ON "savings"."savings_withdrawal_sweep_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_sweep_attempt_reference_key" ON "savings"."savings_withdrawal_sweep_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_withdrawal_sweep_attempt_status_idx" ON "savings"."savings_withdrawal_sweep_attempts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawals_one_inflight_per_account_key" ON "savings"."savings_withdrawals" USING btree ("account_id") WHERE "savings"."savings_withdrawals"."status" NOT IN ('completed', 'cancelled', 'failed');--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD CONSTRAINT "savings_withdrawals_destination_check" CHECK (("savings"."savings_withdrawals"."destination_chain" IS NULL AND "savings"."savings_withdrawals"."destination_address_id" IS NULL AND "savings"."savings_withdrawals"."destination_address" IS NULL AND "savings"."savings_withdrawals"."stellar_treasury_address_id" IS NULL AND "savings"."savings_withdrawals"."stellar_treasury_address" IS NULL AND "savings"."savings_withdrawals"."payout_treasury_address_id" IS NULL AND "savings"."savings_withdrawals"."payout_treasury_address" IS NULL) OR ("savings"."savings_withdrawals"."destination_chain" IN ('Base', 'Solana') AND "savings"."savings_withdrawals"."destination_address_id" IS NOT NULL AND "savings"."savings_withdrawals"."destination_address" IS NOT NULL AND "savings"."savings_withdrawals"."stellar_treasury_address_id" IS NOT NULL AND "savings"."savings_withdrawals"."stellar_treasury_address" IS NOT NULL AND "savings"."savings_withdrawals"."payout_treasury_address_id" IS NOT NULL AND "savings"."savings_withdrawals"."payout_treasury_address" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD CONSTRAINT "savings_withdrawals_payout_amount_check" CHECK ("savings"."savings_withdrawals"."payout_amount_usdc" IS NULL OR "savings"."savings_withdrawals"."payout_amount_usdc" > 0);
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
        (previous_status = 'unstake_pending' AND next_status IN ('liquidity_pending', 'failed')) OR
        (previous_status = 'unstake_pending' AND next_status = 'fee_collection_pending' AND NEW.destination_chain IS NULL) OR
        (previous_status = 'unstake_pending' AND next_status = 'stellar_sweep_pending' AND NEW.destination_chain IN ('Base', 'Solana')) OR
        (previous_status = 'fee_collection_pending' AND next_status = 'completed' AND NEW.destination_chain IS NULL) OR
        (previous_status = 'stellar_sweep_pending' AND next_status = 'destination_payout_pending' AND NEW.destination_chain IN ('Base', 'Solana')) OR
        (previous_status = 'destination_payout_pending' AND next_status = 'completed' AND NEW.destination_chain IN ('Base', 'Solana'))
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation',
            MESSAGE = format('illegal savings withdrawal status transition: %s -> %s', previous_status, next_status);
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER "savings_withdrawals_protect_columns" ON "savings"."savings_withdrawals";
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_protect_columns" BEFORE UPDATE ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'account_id', 'mode', 'amount_usdc', 'quoted_position_usdc',
    'estimated_network_fee_xlm', 'max_network_fee_xlm', 'estimated_fee_usdc', 'max_fee_usdc',
    'fee_payer_address_id', 'fee_payer_address', 'destination_chain', 'destination_address_id',
    'destination_address', 'stellar_treasury_address_id', 'stellar_treasury_address',
    'payout_treasury_address_id', 'payout_treasury_address', 'utilization_at_quote',
    'confirmation_expires_at', 'created_at'
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_withdrawal_payout_assignment"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.payout_amount_usdc IS DISTINCT FROM NEW.payout_amount_usdc AND NOT (
        OLD.payout_amount_usdc IS NULL AND NEW.payout_amount_usdc > 0 AND
        OLD.status::text = 'unstake_pending' AND NEW.status::text = 'stellar_sweep_pending'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation',
            MESSAGE = 'withdrawal payout amount may be assigned once after confirmed unstake';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_enforce_payout_assignment"
BEFORE UPDATE OF "payout_amount_usdc" ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_withdrawal_payout_assignment"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_sweep_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_withdrawal_sweep_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_sweep_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_withdrawal_sweep_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'attempt_index', 'reference', 'amount_usdc', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_sweep_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_withdrawal_sweep_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_payout_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_withdrawal_payout_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_payout_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_withdrawal_payout_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'attempt_index', 'reference', 'amount_usdc', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_payout_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_withdrawal_payout_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_reservations_reject_delete"
BEFORE DELETE ON "savings"."savings_withdrawal_reservations"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_reservations_protect_columns"
BEFORE UPDATE ON "savings"."savings_withdrawal_reservations"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'destination_chain', 'treasury_address_id',
    'amount_usdc', 'expires_at', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawal_reservations_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_withdrawal_reservations"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_reservation_status_transition"();
