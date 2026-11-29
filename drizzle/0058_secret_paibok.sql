CREATE SCHEMA "savings";
--> statement-breakpoint
CREATE TYPE "savings"."savings_account_status" AS ENUM('provisioning', 'ready', 'active', 'blocked');--> statement-breakpoint
CREATE TYPE "savings"."savings_attempt_status" AS ENUM('created', 'submitted', 'reconciling', 'confirmed', 'failed');--> statement-breakpoint
CREATE TYPE "savings"."savings_ledger_status" AS ENUM('awaiting_confirmation', 'source_debit_pending', 'source_debited', 'stellar_credit_pending', 'stellar_credited', 'stake_pending', 'active', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "savings"."savings_reservation_status" AS ENUM('reserved', 'consumed', 'released');--> statement-breakpoint
CREATE TABLE "savings"."savings_accounts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"user_id" text NOT NULL,
	"pool_id" text NOT NULL,
	"stellar_address_id" text,
	"stellar_address" text,
	"status" "savings"."savings_account_status" DEFAULT 'provisioning' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_accounts_stellar_address_pair_check" CHECK (("savings"."savings_accounts"."stellar_address_id" IS NULL) = ("savings"."savings_accounts"."stellar_address" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_ledger" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"account_id" text NOT NULL,
	"amount_usdc" numeric(20, 7) NOT NULL,
	"source_chain" text NOT NULL,
	"source_asset_id" text NOT NULL,
	"source_treasury_address_id" text NOT NULL,
	"source_treasury_address" text NOT NULL,
	"network_fee_amount" numeric(20, 7) NOT NULL,
	"network_fee_asset_id" text NOT NULL,
	"status" "savings"."savings_ledger_status" DEFAULT 'awaiting_confirmation' NOT NULL,
	"confirmation_expires_at" timestamp with time zone NOT NULL,
	"failure_reason" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_ledger_amount_positive_check" CHECK ("savings"."savings_ledger"."amount_usdc" > 0),
	CONSTRAINT "savings_ledger_network_fee_nonnegative_check" CHECK ("savings"."savings_ledger"."network_fee_amount" >= 0),
	CONSTRAINT "savings_ledger_version_nonnegative_check" CHECK ("savings"."savings_ledger"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_pool_snapshot" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"pool_id" text NOT NULL,
	"total_supply_usdc" numeric(24, 7) NOT NULL,
	"total_borrowed_usdc" numeric(24, 7) NOT NULL,
	"utilization" numeric(10, 9) NOT NULL,
	"supply_apy" numeric(12, 9) NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_pool_snapshot_supply_nonnegative_check" CHECK ("savings"."savings_pool_snapshot"."total_supply_usdc" >= 0),
	CONSTRAINT "savings_pool_snapshot_borrowed_nonnegative_check" CHECK ("savings"."savings_pool_snapshot"."total_borrowed_usdc" >= 0),
	CONSTRAINT "savings_pool_snapshot_utilization_check" CHECK ("savings"."savings_pool_snapshot"."utilization" >= 0 AND "savings"."savings_pool_snapshot"."utilization" <= 1)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_source_debit_attempts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"attempt_index" integer NOT NULL,
	"status" "savings"."savings_attempt_status" DEFAULT 'created' NOT NULL,
	"reference" text NOT NULL,
	"provider_transaction_id" text,
	"tx_hash" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_source_debit_attempt_index_check" CHECK ("savings"."savings_source_debit_attempts"."attempt_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_stake_attempts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"attempt_index" integer NOT NULL,
	"status" "savings"."savings_attempt_status" DEFAULT 'created' NOT NULL,
	"reference" text NOT NULL,
	"provider_transaction_id" text,
	"tx_hash" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_stake_attempt_index_check" CHECK ("savings"."savings_stake_attempts"."attempt_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_stellar_credit_attempts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"attempt_index" integer NOT NULL,
	"status" "savings"."savings_attempt_status" DEFAULT 'created' NOT NULL,
	"reference" text NOT NULL,
	"provider_transaction_id" text,
	"tx_hash" text,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_stellar_credit_attempt_index_check" CHECK ("savings"."savings_stellar_credit_attempts"."attempt_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_treasury_reservations" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"treasury_address_id" text NOT NULL,
	"amount_usdc" numeric(20, 7) NOT NULL,
	"status" "savings"."savings_reservation_status" DEFAULT 'reserved' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_treasury_reservations_amount_positive_check" CHECK ("savings"."savings_treasury_reservations"."amount_usdc" > 0)
);
--> statement-breakpoint
ALTER TABLE "savings"."savings_accounts" ADD CONSTRAINT "savings_accounts_user_id_user_v2_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_v2"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_account_id_savings_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "savings"."savings_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_source_debit_attempts" ADD CONSTRAINT "savings_source_debit_attempts_operation_id_savings_ledger_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_stake_attempts" ADD CONSTRAINT "savings_stake_attempts_operation_id_savings_ledger_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_stellar_credit_attempts" ADD CONSTRAINT "savings_stellar_credit_attempts_operation_id_savings_ledger_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_treasury_reservations" ADD CONSTRAINT "savings_treasury_reservations_operation_id_savings_ledger_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_ledger"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "savings_accounts_user_pool_key" ON "savings"."savings_accounts" USING btree ("user_id","pool_id");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_accounts_stellar_address_id_key" ON "savings"."savings_accounts" USING btree ("stellar_address_id") WHERE "savings"."savings_accounts"."stellar_address_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "savings_ledger_account_status_idx" ON "savings"."savings_ledger" USING btree ("account_id","status");--> statement-breakpoint
CREATE INDEX "savings_ledger_status_idx" ON "savings"."savings_ledger" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_ledger_one_inflight_per_account_key" ON "savings"."savings_ledger" USING btree ("account_id") WHERE "savings"."savings_ledger"."status" IN ('awaiting_confirmation', 'source_debit_pending', 'source_debited', 'stellar_credit_pending', 'stellar_credited', 'stake_pending');--> statement-breakpoint
CREATE INDEX "savings_pool_snapshot_pool_captured_idx" ON "savings"."savings_pool_snapshot" USING btree ("pool_id","captured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_source_debit_attempt_operation_key" ON "savings"."savings_source_debit_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_source_debit_attempt_reference_key" ON "savings"."savings_source_debit_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_source_debit_attempt_status_idx" ON "savings"."savings_source_debit_attempts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_stake_attempt_operation_key" ON "savings"."savings_stake_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_stake_attempt_reference_key" ON "savings"."savings_stake_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_stake_attempt_status_idx" ON "savings"."savings_stake_attempts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_stellar_credit_attempt_operation_key" ON "savings"."savings_stellar_credit_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_stellar_credit_attempt_reference_key" ON "savings"."savings_stellar_credit_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_stellar_credit_attempt_status_idx" ON "savings"."savings_stellar_credit_attempts" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_treasury_reservations_operation_key" ON "savings"."savings_treasury_reservations" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "savings_treasury_reservations_status_expiry_idx" ON "savings"."savings_treasury_reservations" USING btree ("status","expires_at");
