DROP INDEX "savings"."savings_ledger_one_inflight_per_account_key";--> statement-breakpoint
DROP TRIGGER "savings_ledger_enforce_status_transition" ON "savings"."savings_ledger";--> statement-breakpoint
CREATE TYPE "savings"."savings_ledger_status_new" AS ENUM('awaiting_confirmation', 'address_preparation_pending', 'source_debit_pending', 'source_debited', 'stellar_credit_pending', 'stellar_credited', 'stake_pending', 'active', 'cancelled', 'failed');--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "status" TYPE "savings"."savings_ledger_status_new" USING "status"::text::"savings"."savings_ledger_status_new";--> statement-breakpoint
DROP TYPE "savings"."savings_ledger_status";--> statement-breakpoint
ALTER TYPE "savings"."savings_ledger_status_new" RENAME TO "savings_ledger_status";--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "status" SET DEFAULT 'awaiting_confirmation';--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "source_treasury_address_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ALTER COLUMN "source_treasury_address" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "funding_route" text DEFAULT 'inventory' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "savings_ledger_one_inflight_per_account_key" ON "savings"."savings_ledger" USING btree ("account_id") WHERE "savings"."savings_ledger"."status" IN ('awaiting_confirmation', 'address_preparation_pending', 'source_debit_pending', 'source_debited', 'stellar_credit_pending', 'stellar_credited', 'stake_pending');--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_funding_route_check" CHECK ("savings"."savings_ledger"."funding_route" IN ('stellar_direct', 'inventory'));--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_funding_route_treasury_check" CHECK (("savings"."savings_ledger"."funding_route" = 'stellar_direct' AND "savings"."savings_ledger"."source_chain" = 'Stellar' AND "savings"."savings_ledger"."source_treasury_address_id" IS NULL AND "savings"."savings_ledger"."source_treasury_address" IS NULL) OR ("savings"."savings_ledger"."funding_route" = 'inventory' AND "savings"."savings_ledger"."source_treasury_address_id" IS NOT NULL AND "savings"."savings_ledger"."source_treasury_address" IS NOT NULL));--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_ledger_status_transition"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    previous_status text := OLD.status::text;
    next_status text := NEW.status::text;
BEGIN
    IF previous_status = next_status THEN
        RETURN NEW;
    END IF;

    IF NOT (
        (previous_status = 'awaiting_confirmation' AND next_status IN (
            'address_preparation_pending', 'source_debit_pending', 'cancelled', 'failed'
        )) OR
        (previous_status = 'address_preparation_pending' AND next_status IN (
            'stake_pending', 'failed'
        )) OR
        (previous_status = 'source_debit_pending' AND next_status IN (
            'source_debited', 'failed'
        )) OR
        (previous_status = 'source_debited' AND next_status = 'stellar_credit_pending') OR
        (previous_status = 'stellar_credit_pending' AND next_status = 'stellar_credited') OR
        (previous_status = 'stellar_credited' AND next_status = 'stake_pending') OR
        (previous_status = 'stake_pending' AND next_status = 'active')
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format(
                'illegal savings ledger status transition: %s -> %s',
                previous_status,
                next_status
            );
    END IF;

    RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "savings_ledger_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_ledger_status_transition"();--> statement-breakpoint
DROP TRIGGER "savings_ledger_protect_columns" ON "savings"."savings_ledger";--> statement-breakpoint
CREATE TRIGGER "savings_ledger_protect_columns"
BEFORE UPDATE ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id',
    'account_id',
    'amount_usdc',
    'funding_route',
    'source_chain',
    'source_asset_id',
    'source_treasury_address_id',
    'source_treasury_address',
    'network_fee_amount',
    'network_fee_asset_id',
    'confirmation_expires_at',
    'created_at'
);
