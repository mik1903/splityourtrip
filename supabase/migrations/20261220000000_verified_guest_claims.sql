-- Only the authenticated, phone-confirmed owner can claim an unlinked guest.
-- No historical friend pointers or already-linked rows are rewritten.
CREATE OR REPLACE FUNCTION public.claim_verified_guest_splits()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  viewer uuid := auth.uid();
  digits text;
  claimed uuid[];
BEGIN
  SELECT regexp_replace(phone, '[^0-9]', '', 'g') INTO digits
  FROM auth.users WHERE id = viewer AND phone_confirmed_at IS NOT NULL;
  IF digits IS NULL OR length(digits) NOT BETWEEN 10 AND 15 THEN
    RETURN json_build_object('success', true, 'claimed_members', 0);
  END IF;

  WITH eligible AS (
    SELECT m.id, count(*) OVER (PARTITION BY m.trip_id) AS matches
    FROM public.trip_members m
    WHERE m.profile_id IS NULL AND m.user_id IS NULL AND m.is_guest
      AND m.status = 'accepted' AND m.role = 'member'
      AND regexp_replace(m.phone_number, '[^0-9]', '', 'g') IN
        (digits, CASE WHEN digits ~ '^91[0-9]{10}$' THEN right(digits, 10) END)
      AND NOT EXISTS (SELECT 1 FROM public.trip_members v WHERE v.trip_id = m.trip_id
        AND (v.profile_id = viewer OR v.user_id = viewer))
      AND NOT EXISTS (SELECT 1 FROM public.expense_splits s WHERE s.member_id = m.id
        AND s.profile_id IS NOT NULL AND s.profile_id <> viewer)
  ), linked AS (
    UPDATE public.trip_members m SET profile_id = viewer, user_id = viewer, is_guest = false
    FROM eligible e WHERE m.id = e.id AND e.matches = 1
      AND m.profile_id IS NULL AND m.user_id IS NULL AND m.is_guest
    RETURNING m.id
  )
  SELECT array_agg(id) INTO claimed FROM linked;
  UPDATE public.expense_splits SET profile_id = viewer
    WHERE member_id = ANY(claimed) AND profile_id IS NULL;
  RETURN json_build_object('success', true, 'claimed_members', coalesce(cardinality(claimed), 0));
END;
$$;
REVOKE ALL ON FUNCTION public.claim_verified_guest_splits() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_verified_guest_splits() TO authenticated;

-- Compatibility for older clients. Never trust their supplied phone or identity.
CREATE OR REPLACE FUNCTION public.claim_unlinked_splits(target_user_id uuid, target_phone text)
RETURNS json LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE WHEN target_user_id = auth.uid() THEN public.claim_verified_guest_splits()
    ELSE json_build_object('success', true, 'claimed_members', 0) END;
$$;
REVOKE ALL ON FUNCTION public.claim_unlinked_splits(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_unlinked_splits(uuid,text) TO authenticated;
