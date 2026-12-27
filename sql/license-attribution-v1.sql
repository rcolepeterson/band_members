-- license-attribution-v1 — bio attribution schema + evidence backfill.
-- RUN IN NEON, one step at a time, BEFORE uploading the code zips
-- (the API also tolerates missing columns, but attribution only
-- renders once these exist). Idempotent; safe to re-run.
--
-- Audit (Aaron, 2026-12-27): bands 10,437 bios / 299 in-text
-- "Source: Wikipedia" suffix (2.9%); band_members 7,296 bios / 0.
-- The backfill below stamps ONLY those 299: the source is stated
-- inside the bio itself, so this is classification, not invention.
-- Every other bio stays bio_source null (= unverified) and rolls
-- forward in the verifier queue. Never relabelled.

-- STEP A (BEFORE row check):
select (select count(*) from bands) as bands_before,
       (select count(*) from band_members) as members_before;

-- STEP B (migration — additive only, no bio text rewritten):
alter table bands
  add column if not exists bio_source text,
  add column if not exists bio_source_url text,
  add column if not exists bio_license text,
  add column if not exists bio_attributed_at timestamptz;

alter table band_members
  add column if not exists bio_source text,
  add column if not exists bio_source_url text,
  add column if not exists bio_license text,
  add column if not exists bio_attributed_at timestamptz;

create index if not exists bands_bio_source_idx on bands (bio_source);
create index if not exists band_members_bio_source_idx on band_members (bio_source);

-- STEP C (source-vocabulary guardrails; audit showed no existing
-- source columns, so no conflicting values can exist):
do $$ begin
  alter table bands add constraint bands_bio_source_check
    check (bio_source is null or bio_source in
      ('wikipedia','musicbrainz','discogs','wikidata','hand-built','user','unverified'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table band_members add constraint band_members_bio_source_check
    check (bio_source is null or bio_source in
      ('wikipedia','musicbrainz','discogs','wikidata','hand-built','user','unverified'));
exception when duplicate_object then null; end $$;

-- STEP D (evidence backfill: in-text suffix only, bands + members):
update bands
   set bio_source = 'wikipedia',
       bio_license = 'CC BY-SA 4.0',
       bio_attributed_at = now()
 where bio_source is null
   and bio ~* 'source:[[:space:]]*wikipedia\.?[[:space:]]*$';

update band_members
   set bio_source = 'wikipedia',
       bio_license = 'CC BY-SA 4.0',
       bio_attributed_at = now()
 where bio_source is null
   and bio ~* 'source:[[:space:]]*wikipedia\.?[[:space:]]*$';

-- STEP E (AFTER row check — counts must match BEFORE; coverage):
select (select count(*) from bands) as bands_after,
       (select count(*) from band_members) as members_after;

select 'bands' as tbl,
       count(nullif(btrim(coalesce(bio, '')), '')) as bios_total,
       count(*) filter (where bio_source is not null and bio_source <> 'unverified') as attributed,
       count(*) filter (where nullif(btrim(coalesce(bio, '')), '') is not null and (bio_source = 'unverified' or bio_source is null)) as unattributed
from bands
union all
select 'band_members',
       count(nullif(btrim(coalesce(bio, '')), '')),
       count(*) filter (where bio_source is not null and bio_source <> 'unverified'),
       count(*) filter (where nullif(btrim(coalesce(bio, '')), '') is not null and (bio_source = 'unverified' or bio_source is null))
from band_members;
