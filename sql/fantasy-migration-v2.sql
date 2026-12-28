-- Fantasy Band Game — migration v2 (2026-12-28): CPU draft.
--
-- RUN THIS FIRST, in Neon's SQL editor, BEFORE deploying the
-- fantasy-cpu-draft-v1 files. The new functions read and write these
-- columns/tables; deploying first would break fantasy play until
-- this runs. It touches only fantasy tables, never graph tables
-- (fantasy value never feeds back into the graph — spec firewall).
--
-- SAFE TO RE-RUN: IF NOT EXISTS throughout, and the backfill only
-- fills rows that have no value yet.
--
-- What changes:
--   fantasy_drafts — one row per user per Pacific day: the live
--     turn-by-turn draft state vs the three CPUs (seat, snake order,
--     picks, log), plus the finished CPU lineups and best CPU score.
--     Server-side state is what makes an abandoned draft resume
--     where it left off and prevents fishing for a better board.
--   fantasy_lineups.cpu_best_score / tier / wins_earned — the two
--     prizes (Aaron, 2026-12-28): beat Gold 69 = tier 'gold', 1 win;
--     beat Gold AND the best CPU = tier 'cpu', 2 wins. Wins stay
--     DERIVED (summed from lineup rows at read time, written by
--     settle from the stored draft), never a counter that can
--     double-count on a re-settle.

create extension if not exists pgcrypto;

create table if not exists fantasy_drafts (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users(id) on delete cascade,
  play_date      text not null,  -- YYYY-MM-DD, Pacific
  seat           integer not null check (seat between 0 and 3),
  status         text not null default 'drafting'
                 check (status in ('drafting', 'complete')),
  state          jsonb not null,
  cpu_lineups    jsonb,
  cpu_best_score numeric(8,2),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (user_id, play_date)
);

create index if not exists fantasy_drafts_play_date_idx
  on fantasy_drafts (play_date);

alter table fantasy_lineups
  add column if not exists cpu_best_score numeric(8,2);
alter table fantasy_lineups
  add column if not exists tier text;
alter table fantasy_lineups
  add column if not exists wins_earned integer;

-- Backfill pre-CPU rows: a settled win was 1 win, anything else 0.
-- Unsettled rows stay null until settle writes them.
update fantasy_lineups
   set wins_earned = case when won then 1 else 0 end,
       tier = case when won then 'gold' else null end
 where wins_earned is null
   and settled_at is not null;
