CREATE TABLE "treasury_rail_ingest_batches" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"rail" text NOT NULL,
	"source" text NOT NULL,
	"account_id" text,
	"recon_date" text NOT NULL,
	"from_date" text NOT NULL,
	"to_date" text NOT NULL,
	"lookback_days" integer NOT NULL,
	"transfer_type" text,
	"status_filter" text,
	"pulled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"page_count" integer NOT NULL,
	"row_count" integer NOT NULL,
	"raw_pages" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"retain_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "treasury_rail_statement_rows" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"first_batch_id" text NOT NULL,
	"last_seen_batch_id" text NOT NULL,
	"rail" text NOT NULL,
	"source" text NOT NULL,
	"provider_row_id" text NOT NULL,
	"session_id" text,
	"payment_reference" text,
	"transfer_type" text,
	"status" text,
	"is_reversed" boolean,
	"amount_native" double precision NOT NULL,
	"currency" text NOT NULL,
	"fees_native" double precision,
	"debit_account_number" text,
	"credit_account_number" text,
	"credit_account_name" text,
	"destination_institution_code" text,
	"narration" text,
	"provider_occurred_at" timestamp with time zone,
	"raw_payload" jsonb NOT NULL,
	"payload_hash" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "treasury_rail_batches_rail_recon_idx" ON "treasury_rail_ingest_batches" USING btree ("rail","recon_date");--> statement-breakpoint
CREATE INDEX "treasury_rail_batches_retain_until_idx" ON "treasury_rail_ingest_batches" USING btree ("retain_until");--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_rail_rows_provider_uidx" ON "treasury_rail_statement_rows" USING btree ("rail","source","provider_row_id");--> statement-breakpoint
CREATE INDEX "treasury_rail_rows_session_idx" ON "treasury_rail_statement_rows" USING btree ("rail","session_id");--> statement-breakpoint
CREATE INDEX "treasury_rail_rows_payment_ref_idx" ON "treasury_rail_statement_rows" USING btree ("rail","payment_reference");--> statement-breakpoint
CREATE INDEX "treasury_rail_rows_occurred_idx" ON "treasury_rail_statement_rows" USING btree ("rail","provider_occurred_at");--> statement-breakpoint
CREATE INDEX "treasury_rail_rows_last_batch_idx" ON "treasury_rail_statement_rows" USING btree ("last_seen_batch_id");