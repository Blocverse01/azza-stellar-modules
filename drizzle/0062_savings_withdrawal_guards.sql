CREATE OR REPLACE FUNCTION "savings"."enforce_withdrawal_status_transition"()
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

    IF previous_status = 'unstake_pending' AND next_status = 'liquidity_pending' AND NOT EXISTS (
        SELECT 1
        FROM "savings"."savings_unstake_attempts"
        WHERE "operation_id" = NEW.id
          AND "status" = 'failed'
          AND "failure_reason" = 'Blend liquidity is temporarily unavailable'
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = 'unstake may return to liquidity pending only after a recoverable liquidity failure';
    END IF;

    IF NOT (
        (previous_status = 'awaiting_confirmation' AND next_status IN (
            'liquidity_pending', 'cancelled'
        )) OR
        (previous_status = 'liquidity_pending' AND next_status IN (
            'unstake_pending', 'cancelled', 'failed'
        )) OR
        (previous_status = 'unstake_pending' AND next_status IN (
            'liquidity_pending', 'completed', 'failed'
        ))
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format(
                'illegal savings withdrawal status transition: %s -> %s',
                previous_status,
                next_status
            );
    END IF;

    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_mutation_lease_status_transition"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.status = NEW.status THEN
        RETURN NEW;
    END IF;
    IF NOT (OLD.status = 'active' AND NEW.status = 'released') THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format(
                'illegal savings mutation lease status transition: %s -> %s',
                OLD.status,
                NEW.status
            );
    END IF;
    IF NEW.operation_type = 'deposit' AND NOT EXISTS (
        SELECT 1 FROM "savings"."savings_ledger"
        WHERE "id" = NEW.operation_id
          AND "account_id" = NEW.account_id
          AND "status" IN ('active', 'cancelled', 'failed')
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = 'deposit mutation lease may be released only for a terminal operation';
    END IF;
    IF NEW.operation_type = 'withdrawal' AND NOT EXISTS (
        SELECT 1 FROM "savings"."savings_withdrawals"
        WHERE "id" = NEW.operation_id
          AND "account_id" = NEW.account_id
          AND "status" IN ('completed', 'cancelled', 'failed')
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = 'withdrawal mutation lease may be released only for a terminal operation';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_mutation_lease_target"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.operation_type = 'deposit' AND NOT EXISTS (
        SELECT 1 FROM "savings"."savings_ledger"
        WHERE "id" = NEW.operation_id AND "account_id" = NEW.account_id
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'foreign_key_violation',
            MESSAGE = 'deposit mutation lease does not match a savings operation';
    END IF;
    IF NEW.operation_type = 'withdrawal' AND NOT EXISTS (
        SELECT 1 FROM "savings"."savings_withdrawals"
        WHERE "id" = NEW.operation_id AND "account_id" = NEW.account_id
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'foreign_key_violation',
            MESSAGE = 'withdrawal mutation lease does not match a savings withdrawal';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_reject_delete"
BEFORE DELETE ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_protect_columns"
BEFORE UPDATE ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id',
    'account_id',
    'mode',
    'amount_usdc',
    'quoted_position_usdc',
    'estimated_network_fee_xlm',
    'max_network_fee_xlm',
    'utilization_at_quote',
    'confirmation_expires_at',
    'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_withdrawals_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_withdrawals"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_withdrawal_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_unstake_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_unstake_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_unstake_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_unstake_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id',
    'operation_id',
    'attempt_index',
    'reference',
    'position_balance_before_usdc',
    'principal_reduction_usdc',
    'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_unstake_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_unstake_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_mutation_leases_reject_delete"
BEFORE DELETE ON "savings"."savings_mutation_leases"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_mutation_leases_protect_columns"
BEFORE UPDATE ON "savings"."savings_mutation_leases"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id',
    'account_id',
    'operation_type',
    'operation_id',
    'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_mutation_leases_enforce_target"
BEFORE INSERT ON "savings"."savings_mutation_leases"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_mutation_lease_target"();
--> statement-breakpoint
CREATE TRIGGER "savings_mutation_leases_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_mutation_leases"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_mutation_lease_status_transition"();
--> statement-breakpoint
INSERT INTO "savings"."savings_mutation_leases" (
    "account_id", "operation_type", "operation_id", "status"
)
SELECT "account_id", 'deposit', "id", 'active'
FROM "savings"."savings_ledger"
WHERE "status" IN (
    'address_preparation_pending',
    'source_debit_pending',
    'source_debited',
    'stellar_credit_pending',
    'stellar_credited',
    'stake_pending'
)
ON CONFLICT DO NOTHING;
