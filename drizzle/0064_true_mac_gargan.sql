ALTER TYPE "savings"."savings_withdrawal_status" ADD VALUE 'fee_collection_pending' BEFORE 'completed';--> statement-breakpoint
CREATE TABLE "savings"."savings_withdrawal_fee_attempts" (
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
	CONSTRAINT "savings_withdrawal_fee_attempt_index_check" CHECK ("savings"."savings_withdrawal_fee_attempts"."attempt_index" >= 0),
	CONSTRAINT "savings_withdrawal_fee_attempt_amount_check" CHECK ("savings"."savings_withdrawal_fee_attempts"."amount_usdc" > 0)
);
--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "estimated_blend_fee_xlm" numeric(20, 7) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "estimated_fee_usdc" numeric(20, 7) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "max_fee_usdc" numeric(20, 7) DEFAULT '0.0000001' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "charged_fee_usdc" numeric(20, 7);--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "fee_payer_address_id" text DEFAULT 'legacy-unconfigured' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD COLUMN "fee_payer_address" text DEFAULT 'legacy-unconfigured' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "estimated_fee_usdc" numeric(20, 7);--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "max_fee_usdc" numeric(20, 7) DEFAULT '0.0000001' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "charged_fee_usdc" numeric(20, 7);--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "fee_payer_address_id" text DEFAULT 'legacy-unconfigured' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD COLUMN "fee_payer_address" text DEFAULT 'legacy-unconfigured' NOT NULL;--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawal_fee_attempts" ADD CONSTRAINT "savings_withdrawal_fee_attempts_operation_id_savings_withdrawals_id_fk" FOREIGN KEY ("operation_id") REFERENCES "savings"."savings_withdrawals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_fee_attempt_operation_key" ON "savings"."savings_withdrawal_fee_attempts" USING btree ("operation_id","attempt_index");--> statement-breakpoint
CREATE UNIQUE INDEX "savings_withdrawal_fee_attempt_reference_key" ON "savings"."savings_withdrawal_fee_attempts" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "savings_withdrawal_fee_attempt_status_idx" ON "savings"."savings_withdrawal_fee_attempts" USING btree ("status");--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_blend_fee_nonnegative_check" CHECK ("savings"."savings_ledger"."estimated_blend_fee_xlm" >= 0);--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_fee_usdc_nonnegative_check" CHECK ("savings"."savings_ledger"."estimated_fee_usdc" >= 0);--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_max_fee_usdc_positive_check" CHECK ("savings"."savings_ledger"."max_fee_usdc" > 0);--> statement-breakpoint
ALTER TABLE "savings"."savings_ledger" ADD CONSTRAINT "savings_ledger_charged_fee_usdc_check" CHECK ("savings"."savings_ledger"."charged_fee_usdc" IS NULL OR ("savings"."savings_ledger"."charged_fee_usdc" > 0 AND "savings"."savings_ledger"."charged_fee_usdc" <= "savings"."savings_ledger"."max_fee_usdc"));--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD CONSTRAINT "savings_withdrawals_estimated_fee_usdc_check" CHECK ("savings"."savings_withdrawals"."estimated_fee_usdc" IS NULL OR "savings"."savings_withdrawals"."estimated_fee_usdc" >= 0);--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD CONSTRAINT "savings_withdrawals_max_fee_usdc_positive_check" CHECK ("savings"."savings_withdrawals"."max_fee_usdc" > 0);--> statement-breakpoint
ALTER TABLE "savings"."savings_withdrawals" ADD CONSTRAINT "savings_withdrawals_charged_fee_usdc_check" CHECK ("savings"."savings_withdrawals"."charged_fee_usdc" IS NULL OR ("savings"."savings_withdrawals"."charged_fee_usdc" > 0 AND "savings"."savings_withdrawals"."charged_fee_usdc" <= "savings"."savings_withdrawals"."max_fee_usdc"));
