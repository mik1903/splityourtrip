-- Apply with the 20261112 dispute columns before allowing clients to read
-- their new defaults. Legacy clients stored the pause only in merchant_name.
-- Amount and date stay in the JSON payload for compatibility.
DO $$
DECLARE
  bill record;
  meta jsonb;
  reporter uuid;
  reported_at timestamptz;
BEGIN
  FOR bill IN
    SELECT id, to_jsonb(e)->>'merchant_name' AS payload
    FROM public.expenses AS e
    WHERE NOT coalesce(is_paused, false) AND NOT coalesce(is_disputed, false)
      AND coalesce(status, 'active') = 'active'
      AND dispute_reason IS NULL AND disputed_at IS NULL AND disputed_by IS NULL
      AND disputed_by_name IS NULL
      AND ltrim(to_jsonb(e)->>'merchant_name') LIKE '{%'
    FOR UPDATE
  LOOP
    BEGIN
      meta := bill.payload::jsonb;
    EXCEPTION WHEN data_exception THEN
      CONTINUE;
    END;
    IF NOT (meta @> '{"is_paused":true}' OR meta @> '{"is_disputed":true}'
            OR coalesce(meta->>'status','') IN ('paused','disputed')) THEN
      CONTINUE;
    END IF;
    BEGIN
      reporter := (meta->>'disputed_by')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      reporter := NULL;
    END;
    BEGIN
      reported_at := (meta->>'disputed_at')::timestamptz;
    EXCEPTION WHEN data_exception THEN
      reported_at := NULL;
    END;
    UPDATE public.expenses
    SET is_paused = true, is_disputed = true,
        status = CASE WHEN meta->>'status' = 'disputed' THEN 'disputed' ELSE 'paused' END,
        dispute_reason = meta->>'dispute_reason', disputed_by = reporter,
        disputed_by_name = meta->>'disputed_by_name', disputed_at = reported_at
    WHERE id = bill.id;
  END LOOP;
END $$;
