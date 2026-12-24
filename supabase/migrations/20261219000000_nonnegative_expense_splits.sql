-- QA-02. Enforce new writes without guessing how to repair historic shares.
-- Review negative rows before validating the constraint against older data.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.expense_splits'::regclass
      AND conname = 'expense_splits_nonnegative_paise'
  ) THEN
    ALTER TABLE public.expense_splits
      ADD CONSTRAINT expense_splits_nonnegative_paise
      CHECK (amount >= 0 AND share_amount >= 0) NOT VALID;
  END IF;
END $$;
