-- Optional per-person trip budget in whole paise. Null means no budget is set.
-- Until this is applied, the app keeps budgets on the device and uploads them afterwards.
alter table public.trips
  add column if not exists budget_per_person_paise bigint
    check (budget_per_person_paise > 0);
