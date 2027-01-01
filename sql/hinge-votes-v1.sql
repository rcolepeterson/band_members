-- The Hinge — "Your Δ" votes, migration v1 (2026-12-31).
--
-- RUN THIS FIRST, in Neon's SQL editor, BEFORE merging/deploying the
-- hinge-your-delta-v1 files. The vote function reads and writes this
-- table; deploying first would leave the vote button erroring until
-- this runs. (The function also creates the table if it is missing,
-- so a slipped order degrades instead of breaking — but run this
-- first anyway, it is the canonical schema.)
--
-- SAFE TO RE-RUN: IF NOT EXISTS throughout.
--
-- What it holds:
--   hinge_votes — one row per anonymous browser per hinge. The
--     voter_token is a random string the page generates once and
--     keeps in localStorage; no account, no email, nothing that
--     identifies a person. dial_1..dial_4 are where that voter
--     dragged the blue (changed-side) dots, 0–100. delta is the
--     voter's Δ, computed server-side from the editorial originals
--     (never trusted from the client). Re-voting upserts the same
--     row, so changing your mind updates the average without
--     double-counting you. Community Δ = average of delta;
--     the white node on each dial = average of that dial column.

create table if not exists hinge_votes (
  slug        text not null,
  voter_token text not null,
  dial_1      integer not null check (dial_1 between 0 and 100),
  dial_2      integer not null check (dial_2 between 0 and 100),
  dial_3      integer not null check (dial_3 between 0 and 100),
  dial_4      integer not null check (dial_4 between 0 and 100),
  delta       integer not null check (delta between 0 and 100),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (slug, voter_token)
);

create index if not exists hinge_votes_slug_idx
  on hinge_votes (slug);
