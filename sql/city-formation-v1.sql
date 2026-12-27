-- city-formation-v1 — formation/origin cities for ALL bands + members.
-- RUN IN NEON, one step at a time. Idempotent; safe to re-run.
--
-- Rule (Aaron, Dec 27, 2026): primary city = city the band is known
-- for being from (identity/scene/display, UNCHANGED here, unique
-- index untouched). Formation city is first-class and listed when it
-- differs. Also-cities = real relocations only, sparse by design.
-- Symmetry: members mirror with origin (hometown/birthplace) fields.
-- Classify-don't-invent: formed_in/origin stamped ONLY on evidence
-- (MusicBrainz begin-area, Wikidata P740/P19, Wikipedia formation
-- text, official sources). Unknown stays null and rolls forward in
-- the revolving verifier queue. Never guess. Never change primary.

-- STEP A (BEFORE row check):
select (select count(*) from bands) as bands_before,
       (select count(*) from band_members) as members_before;

-- STEP B (migration — additive only, no data rewritten):
alter table bands
  add column if not exists formed_in_city text,
  add column if not exists formed_in_state text,
  add column if not exists formed_in_country text,
  add column if not exists also_cities jsonb not null default '[]'::jsonb;

alter table band_members
  add column if not exists origin_city text,
  add column if not exists origin_state text,
  add column if not exists origin_country text,
  add column if not exists also_cities jsonb not null default '[]'::jsonb;

create index if not exists bands_formed_in_city_idx on bands (formed_in_city);
create index if not exists band_members_origin_city_idx on band_members (origin_city);

-- STEP C (Alice Cooper proof packet — first band, evidence cited):
-- Formed Phoenix, Arizona (high-school band, Cortez HS); home/known-for
-- Detroit (relocated ~1970, broke there). Primary city stays Detroit.
-- Sources: alicecooper.com/about ("band formed while they were all in
-- high school in Phoenix"), Britannica (formed Phoenix, relocated
-- Detroit), MusicBrainz begin-area Phoenix, Wikipedia Origin Phoenix.
-- also_cities: Los Angeles (relocated late 1960s, pre-Detroit) —
-- real relocation, evidence in same sources.
update bands
   set formed_in_city = 'Phoenix',
       formed_in_state = 'AZ',
       formed_in_country = 'USA',
       also_cities = '[{"city":"Los Angeles","state":"CA","country":"USA","years":"1967-1970"}]'::jsonb
 where name = 'Alice Cooper'
   and city = 'Detroit';

-- STEP D (AFTER row check — counts must match BEFORE; coverage):
select (select count(*) from bands) as bands_after,
       (select count(*) from band_members) as members_after;

select 'bands' as tbl,
       count(*) as total,
       count(*) filter (where formed_in_city is not null) as formed_in_known,
       count(*) filter (where formed_in_city is null) as formed_in_unknown,
       count(*) filter (where jsonb_array_length(also_cities) > 0) as with_also_cities
from bands
union all
select 'band_members',
       count(*),
       count(*) filter (where origin_city is not null),
       count(*) filter (where origin_city is null),
       count(*) filter (where jsonb_array_length(also_cities) > 0)
from band_members;

-- STEP E (dry-run counts for verifier write-back batches — read-only):
-- The revolving verifier stamps formed_in/origin in local state first.
-- Each Neon write-back batch Aaron runs starts with counts like these
-- (dry-run first, one door: SQL/Neon), then guarded updates that only
-- fill nulls, e.g.:
--   update bands set formed_in_city = '...', formed_in_state = '...',
--     formed_in_country = '...'
--   where id = '...' and formed_in_city is null;
-- Primary city is never in a write-back SET clause.
select count(*) as bands_awaiting_formation_evidence
from bands where formed_in_city is null;
select count(*) as members_awaiting_origin_evidence
from band_members where origin_city is null;
