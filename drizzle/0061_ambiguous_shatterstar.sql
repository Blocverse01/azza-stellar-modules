CREATE TYPE "savings"."savings_mutation_lease_status" AS ENUM('active', 'released');--> statement-breakpoint
CREATE TYPE "savings"."savings_withdrawal_mode" AS ENUM('partial', 'full');--> statement-breakpoint
CREATE TYPE "savings"."savings_withdrawal_status" AS ENUM('awaiting_confirmation', 'liquidity_pending', 'unstake_pending', 'completed', 'cancelled', 'failed');--> statement-breakpoint
CREATE TABLE "savings"."savings_mutation_leases" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"account_id" text NOT NULL,
	"operation_type" text NOT NULL,
	"operation_id" text NOT NULL,
	"status" "savings"."savings_mutation_lease_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_mutation_leases_operation_type_check" CHECK ("savings"."savings_mutation_leases"."operation_type" IN ('deposit', 'withdrawal'))
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_unstake_attempts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"operation_id" text NOT NULL,
	"attempt_index" integer NOT NULL,
	"status" "savings"."savings_attempt_status" DEFAULT 'created' NOT NULL,
	"reference" text NOT NULL,
	"provider_transaction_id" text,
	"tx_hash" text,
	"failure_reason" text,
	"position_balance_before_usdc" numeric(20, 7) NOT NULL,
	"principal_reduction_usdc" numeric(20, 7) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_unstake_attempt_index_check" CHECK ("savings"."savings_unstake_attempts"."attempt_index" >= 0),
	CONSTRAINT "savings_unstake_attempt_position_positive_check" CHECK ("savings"."savings_unstake_attempts"."position_balance_before_usdc" > 0),
	CONSTRAINT "savings_unstake_attempt_principal_reduction_check" CHECK ("savings"."savings_unstake_attempts"."principal_reduction_usdc" >= 0)
);
--> statement-breakpoint
CREATE TABLE "savings"."savings_withdrawals" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"account_id" text NOT NULL,
	"mode" "savings"."savings_withdrawal_mode" NOT NULL,
	"amount_usdc" numeric(20, 7),
	"quoted_position_usdc" numeric(20, 7) NOT NULL,
	"estimated_network_fee_xlm" numeric(20, 7),
	"max_network_fee_xlm" numeric(20, 7) NOT NULL,
	"utilization_at_quote" numeric(10, 9) NOT NULL,
	"status" "savings"."savings_withdrawal_status" DEFAULT 'awaiting_confirmation' NOT NULL,
	"confirmation_expires_at" timestamp with time zone NOT NULL,
	"liquidity_deadline_at" timestamp with time zone,
	"principal_reduction_usdc" numeric(20, 7),
	"failure_reason" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_withdrawals_mode_amount_check" CHECK (("savings"."savings_withdrawals"."mode" = 'full' AND "savings"."savings_withdrawals"."amount_usdc" IS NULL) OR ("savings"."savings_withdrawals"."mode" = 'partial' AND "savings"."savings_withdrawals"."amount_usdc" > 0)),
	CONSTRAINT "savings_withdrawals_quoted_position_positive_check" CHECK ("savings"."savings_withdrawals"."quoted_position_usdc" > 0),
	CONSTRAINT "savings_withdrawals_estimated_fee_nonnegative_check" CHECK ("savings"."savings_withdrawals"."estimated_network_fee_xlm" IS NULL OR "savings"."savings_withdrawals"."estimated_network_fee_xlm" >= 0),
	CONSTRAINT "savings_withdrawals_max_fee_positive_check" CHECK ("savings"."savings_withdrawals"."max_network_fee_xlm" > 0),
	CONSTRAINT "savings_withdrawals_utilization_check" CHECK ("savings"."savings_withdrawals"."utilization_at_quote" >= 0 AND "savings"."savings_withdrawals"."utilization_at_quote" <= 1),
	CONSTRAINT "savings_withdrawals_principal_reduction_check" CHECK ("savings"."savings_withdrawals"."principal_reduction_usdc" IS NULL OR "savings"."savings_withdrawals"."principal_reduction_usdc" >= 0),
	CONSTRAINT "savings_withdrawals_version_nonnegative_check" CHECK ("savings"."savings_withdrawals"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "savings"."savings_mutation_leases" ADD CONSTRAINT "savings_mutation_leases_account_id_savings_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "savings"."savings_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_unstake_attempts" ADD CONSTRAINT "savings_unstake_attempts_operation_id_savings_withdrawals_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_withdrawals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD CONSTRAINT "savings_withdrawals_account_id_savings_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "savings"."savings_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "savings_mutation_leases_operation_key" ON "savings"."savings_mutation_leases" USING btree ("operation_type","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_mutation_leases_one_active_per_account_key" ON "savings"."savings_mutation_leases" USING btree ("account_id") WHERE "savings"."savings_mutation_leases"."status" = 'active';--> statement-breakpoint
CREATE INDEX "savings_mutation_leases_status_idx" ON "savings"."savings_mutation_leases" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_unstake_attempt_operation_key" ON "savings"."savings_unstake_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_unstake_attempt_reference_key" ON "savings"."savings_unstake_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_unstake_attempt_status_idx" ON "savings"."savings_unstake_attempts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "savings_withdrawals_account_status_idx" ON "savings"."savings_withdrawals" USING btree ("account_id","status");--> statement-breakpoint
CREATE INDEX "savings_withdrawals_status_deadline_idx" ON "savings"."savings_withdrawals" USING btree ("status","liquidity_deadline_at");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawals_one_inflight_per_account_key" ON "savings"."savings_withdrawals" USING btree ("account_id") WHERE "savings"."savings_withdrawals"."status" IN ('awaiting_confirmation', 'liquidity_pending', 'unstake_pending');
