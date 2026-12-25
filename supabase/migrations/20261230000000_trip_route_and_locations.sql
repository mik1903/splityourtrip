-- Optional schema extension for trip destinations, route itinerary stops, and poll locations.
-- App code degrades gracefully to local AppStorage if these columns are not yet present.

alter table public.trips
  add column if not exists destination_location text,
  add column if not exists destination_latitude double precision,
  add column if not exists destination_longitude double precision,
  add column if not exists route_stops jsonb default '[]'::jsonb;

alter table public.group_polls
  add column if not exists location_name text,
  add column if not exists location_latitude double precision,
  add column if not exists location_longitude double precision;

alter table public.group_choices
  add column if not exists location_name text,
  add column if not exists location_latitude double precision,
  add column if not exists location_longitude double precision;
