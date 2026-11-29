CREATE TABLE IF NOT EXISTS "blockradar_payout_fee" (
	"payment_method_type" text PRIMARY KEY NOT NULL,
	"offramp_fee_percentage" double precision NOT NULL,
	"offramp_min_fee_usd" double precision DEFAULT 0 NOT NULL,
	"offramp_max_fee_usd" double precision DEFAULT 0 NOT NULL,
	"conditional_fee_percentage_config" json DEFAULT '[]'::json NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 0 NOT NULL
);
