CREATE OR REPLACE FUNCTION "savings"."reject_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION USING
        ERRCODE = 'check_violation',
        MESSAGE = format('deletion from savings.%I is not permitted', TG_TABLE_NAME);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."protect_columns"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    protected_column text;
    protected_index integer;
BEGIN
    IF TG_NARGS = 0 THEN
        RETURN NEW;
    END IF;

    FOR protected_index IN 0..TG_NARGS - 1 LOOP
        protected_column := TG_ARGV[protected_index];
        IF (to_jsonb(OLD) -> protected_column) IS DISTINCT FROM
           (to_jsonb(NEW) -> protected_column) THEN
            RAISE EXCEPTION USING
                ERRCODE = 'check_violation',
                MESSAGE = format(
                    'column savings.%I.%I is immutable',
                    TG_TABLE_NAME,
                    protected_column
                );
        END IF;
    END LOOP;

    RETURN NEW;
END;
$$;
--> statement-breakpoint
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
            'source_debit_pending', 'cancelled', 'failed'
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
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_attempt_status_transition"()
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
        (previous_status = 'created' AND next_status IN (
            'submitted', 'reconciling', 'failed'
        )) OR
        (previous_status = 'submitted' AND next_status IN (
            'reconciling', 'confirmed', 'failed'
        )) OR
        (previous_status = 'reconciling' AND next_status IN (
            'confirmed', 'failed'
        ))
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format(
                'illegal savings attempt status transition: %s -> %s',
                previous_status,
                next_status
            );
    END IF;

    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "savings"."enforce_reservation_status_transition"()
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
        previous_status = 'reserved' AND next_status IN ('consumed', 'released')
    ) THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format(
                'illegal savings reservation status transition: %s -> %s',
                previous_status,
                next_status
            );
    END IF;

    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "savings_ledger_reject_delete"
BEFORE DELETE ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_ledger_protect_columns"
BEFORE UPDATE ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id',
    'account_id',
    'amount_usdc',
    'source_chain',
    'source_asset_id',
    'source_treasury_address_id',
    'source_treasury_address',
    'network_fee_amount',
    'network_fee_asset_id',
    'confirmation_expires_at',
    'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_ledger_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_ledger"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_ledger_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_source_debit_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_source_debit_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_source_debit_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_source_debit_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'attempt_index', 'reference', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_source_debit_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_source_debit_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_stellar_credit_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_stellar_credit_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_stellar_credit_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_stellar_credit_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'attempt_index', 'reference', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_stellar_credit_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_stellar_credit_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_stake_attempts_reject_delete"
BEFORE DELETE ON "savings"."savings_stake_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_stake_attempts_protect_columns"
BEFORE UPDATE ON "savings"."savings_stake_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id', 'operation_id', 'attempt_index', 'reference', 'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_stake_attempts_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_stake_attempts"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_attempt_status_transition"();
--> statement-breakpoint
CREATE TRIGGER "savings_treasury_reservations_reject_delete"
BEFORE DELETE ON "savings"."savings_treasury_reservations"
FOR EACH ROW EXECUTE FUNCTION "savings"."reject_delete"();
--> statement-breakpoint
CREATE TRIGGER "savings_treasury_reservations_protect_columns"
BEFORE UPDATE ON "savings"."savings_treasury_reservations"
FOR EACH ROW EXECUTE FUNCTION "savings"."protect_columns"(
    'id',
    'operation_id',
    'treasury_address_id',
    'amount_usdc',
    'expires_at',
    'created_at'
);
--> statement-breakpoint
CREATE TRIGGER "savings_treasury_reservations_enforce_status_transition"
BEFORE UPDATE OF "status" ON "savings"."savings_treasury_reservations"
FOR EACH ROW EXECUTE FUNCTION "savings"."enforce_reservation_status_transition"();
