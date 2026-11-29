-- SE-TR-RAIL-3: match artifacts (hard/soft/unmatched) retained ≥24 months.
-- IF NOT EXISTS so a shared-DB ops migration can land first.

CREATE TABLE IF NOT EXISTS "treasury_rail_match_artifacts" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"recon_date" text NOT NULL,
	"rail" text NOT NULL,
	"kind" text NOT NULL,
	"match_key" text NOT NULL,
	"provider_row_id" text,
	"azza_transaction_id" text,
	"key_used" text,
	"status" text NOT NULL,
	"exception_type" text,
	"amount_native" double precision NOT NULL,
	"currency" text NOT NULL,
	"payload" jsonb NOT NULL,
	"retain_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "treasury_rail_match_uidx" ON "treasury_rail_match_artifacts" USING btree ("recon_date","rail","kind","match_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "treasury_rail_match_recon_idx" ON "treasury_rail_match_artifacts" USING btree ("recon_date","rail");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "treasury_rail_match_status_idx" ON "treasury_rail_match_artifacts" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "treasury_rail_match_retain_idx" ON "treasury_rail_match_artifacts" USING btree ("retain_until");
