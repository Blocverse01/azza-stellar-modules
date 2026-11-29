-- A confirmed deposit can fail after the user's source debit has succeeded.
-- Those failures must become terminally visible instead of remaining in a
-- pending state forever. Recovery accounting and alerts are handled by the
-- application/reconciliation layer.
CREATE OR REPLACE FUNCTION "savings"."enforce_ledger_status_transition"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_status text := OLD.status::text;
    next_status text := NEW.status::text;
BEGIN
    IF previous_status = next_status THEN RETURN NEW; END IF;
    IF NOT (
        (previous_status = 'awaiting_confirmation' AND next_status IN ('source_debit_pending', 'cancelled', 'failed')) OR
        (previous_status = 'source_debit_pending' AND (
            (OLD.funding_route = 'stellar_direct' AND next_status = 'address_preparation_pending') OR
            (OLD.funding_route = 'inventory' AND next_status = 'source_debited') OR
            next_status = 'failed'
        )) OR
        (previous_status = 'address_preparation_pending' AND next_status IN ('stake_pending', 'failed')) OR
        (previous_status = 'source_debited' AND next_status IN ('stellar_credit_pending', 'failed')) OR
        (previous_status = 'stellar_credit_pending' AND next_status IN ('stellar_credited', 'failed')) OR
        (previous_status = 'stellar_credited' AND next_status IN ('stake_pending', 'failed')) OR
        (previous_status = 'stake_pending' AND next_status IN ('active', 'failed'))
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation',
            MESSAGE = format('illegal savings ledger status transition: %s -> %s', previous_status, next_status);
    END IF;
    RETURN NEW;
END;
$$;
