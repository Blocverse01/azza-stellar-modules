-- BankLocal is CAD; GBP cannot share that PK. Placeholder copies the CAD row when
-- present, otherwise 0/0/0. TC must set Azza pricing before enabling GBP payouts.
INSERT INTO "blockradar_payout_fee" (
	"payment_method_type",
	"offramp_fee_percentage",
	"offramp_min_fee_usd",
	"offramp_max_fee_usd",
	"conditional_fee_percentage_config"
)
SELECT
	'BankLocalGbp',
	COALESCE(src."offramp_fee_percentage", 0),
	COALESCE(src."offramp_min_fee_usd", 0),
	COALESCE(src."offramp_max_fee_usd", 0),
	COALESCE(src."conditional_fee_percentage_config", '[]'::json)
FROM (SELECT 1) AS dummy
LEFT JOIN "blockradar_payout_fee" src
	ON src."payment_method_type" = 'BankLocal'
WHERE NOT EXISTS (
	SELECT 1 FROM "blockradar_payout_fee" WHERE "payment_method_type" = 'BankLocalGbp'
);
