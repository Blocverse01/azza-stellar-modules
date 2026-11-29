CREATE TABLE IF NOT EXISTS "blockradar_saved_beneficiaries" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"user_id" text NOT NULL,
	"currency" text NOT NULL,
	"nickname" text NOT NULL,
	"account_holder_name" text NOT NULL,
	"account_last4" text NOT NULL,
	"fingerprint" text NOT NULL,
	"sealed_details" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "blockradar_saved_beneficiaries_user_nickname_uidx" ON "blockradar_saved_beneficiaries" ("user_id","currency","nickname");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "blockradar_saved_beneficiaries_user_fingerprint_uidx" ON "blockradar_saved_beneficiaries" ("user_id","currency","fingerprint");
