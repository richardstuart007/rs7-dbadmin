# PLAN_bridge-tracker-promote — rs7-dbadmin

## Title
One-click "Copy rs7-bridge-tracker: local → prod" button

## Background
rs7-bridge-tracker now loads data only into its LOCAL database (bookmarklet loads on
localhost:4040) and runs Finish (partners + stats) there. Prod (Neon, read-only for the public
site) is refreshed from local roughly **weekly**. Today that is done by hand on the Copy Tables
tab (11 Truncate clicks + manual selection of 11 of 15 tables + free source/target pickers).
This adds a dedicated tab that does the whole copy in one confirmed run, built entirely from
dbadmin's existing copy functions.

## Agreed decisions
- **Direction fixed:** `rs7-bridge-tracker.local` → `rs7-bridge-tracker.production` only (the
  existing `connections.json` entries — no URLs in code, none printed or logged). No pickers on
  the tab, so it cannot be reversed or pointed at another project.
- **Full replace, agreed explicitly:** each prod table is emptied in code (existing
  `truncate_table`) and refilled from local. This is acceptable **only** because local is the
  full source of truth for rs7-bridge-tracker and the user explicitly asked for a replace-copy.
  Accepted consequence: rows that exist only on prod are removed.
- **Copy mechanism:** reuse the existing pg_dump → psql path (`copy_tables`), which also repairs
  each table's sequence to MAX. `/api/copy` (SSE route) is **not** used or changed.
- **No transactions:** a failure stops the run at that table and is reported; the user re-runs.
- **`session_replication_role`:** unchanged (not touched by this path).
- **Schema check:** unchanged `compare_tables` (full per-table DDL compare). Any of the 11 tables
  not `identical` → stop, show the diff, copy nothing.
- **Tables:** plain `<table>` markup like the rest of dbadmin (no new shared table component —
  agreed as not worth it). Every control is an rs7-shared component.
- **Tab:** "Bridge Tracker → Prod", placed after "Copy Tables".
- **No schema changes** to either database.

### Tables copied (in this order)
tpl_players, tse_sessions, tre_results, tpa_partners, ta1_player_stats, ta2_partner_stats,
tcl_clubs, tgr_grades, trk_ranks, tet_event_types, tpip_pipelinelog

### Not copied
ts0_scraped, ts1_sessions, ts2_results (staging), xlg_logging (logs)

## Plan
- [x] **1. Constants** — create `src/lib/constants.ts` (project has no constants file yet) with:
  - `BRIDGE_TRACKER_PROMOTE_SOURCE_KEY = 'rs7-bridge-tracker.local'`
  - `BRIDGE_TRACKER_PROMOTE_TARGET_KEY = 'rs7-bridge-tracker.production'`
  - `BRIDGE_TRACKER_PROMOTE_TABLES` = the 11 tables above, in that order
- [x] **2. `copy_tables` error detection** (`src/actions/copyTablesActions.ts`) — run psql with
  `-v ON_ERROR_STOP=1` and include psql's stderr when parsing for errors, so a failed load is
  reported as ERROR instead of being missed. Benefits the existing Copy Tables tab too; no other
  behaviour change.
- [x] **3. Server actions** — new `src/actions/bridgeTrackerPromoteActions.ts`:
  - `fetch_max_se_date({ url, caller, label })` — `SELECT MAX(se_date)` from `tse_sessions`
    (read-only; follows `schemaSyncActions` URL-function pattern)
  - `promote_table({ sourceUrl, targetUrl, table, sourceLabel, targetLabel, caller })` — calls the
    existing `truncate_table`, then the existing `copy_tables` for that one table; returns
    success, rows copied and the logs; stops (returns failure) on the first error
  - `promote_log({ stage, msg, severity, caller })` — `write_logging` wrapper for the run's start
    and outcome lines (`lg_functionname: 'promote_bridge_tracker'`); per-table lines come from
    the existing `truncate_table`/`copy_tables` logging
- [x] **4. Component** — new `src/components/BridgeTrackerPromoteConn.tsx`:
  - Resolves the two connections by the constant keys; shows an error if either is missing
  - **Check** (`MyButton`): runs `compare_tables`, keeps only the 11 tables; any non-identical
    table → list it with the existing `lineDiff`/`DiffPreBlock` diff and disable Copy. Otherwise
    shows the preview table: per table local rows / prod rows, plus latest `se_date` on each side
  - **Copy to prod** (`MyButton`, enabled only after a clean Check): `MyConfirmDialog` with
    FROM/TO labels, table count, and the "prod tables are replaced" warning. Nothing written
    before confirm
  - Run: `promote_log` start → `promote_table` per table in order, updating a per-table status
    (Waiting / Copying / Done / Error) in the same table as it goes → stop at first failure,
    showing table + error → re-count both sides → per table rows copied, local count, prod count,
    OK / MISMATCH → `promote_log` outcome
  - `MyHelp` explaining the fixed direction, replace behaviour and excluded tables
- [x] **5. Tab** — add `{ id: 'promote', label: 'Bridge Tracker → Prod' }` after Copy Tables in
  `src/components/DatabaseToolsConn.tsx` and render `BridgeTrackerPromoteConn`
- [x] **6. Project `.claude/CLAUDE.md`** — add the new component/actions/constants file to the
  Architecture section
- [x] **7. Type check** — `npx tsc --noEmit`
- [x] **8. Fast Drop / Truncate on the Copy Tables tab** (user report 2026-12-14: Drop takes
  10+ seconds) — `CopyTableConn` `performDrop` / `performTruncate` no longer re-run the full
  `compare_tables` (two sequential pg_dumps + 8 new-connection metadata queries) afterwards;
  on success they update just that row in place (Drop → Source Only with target values blank,
  or row removed if it was Target Only; Truncate → target count 0, target seq/max id/size blank
  until the next Refresh). Load / Refresh still run the full comparison.

## Changes
### src/lib/constants.ts (new)
- Project constants file (none existed). `BRIDGE_TRACKER_PROMOTE_SOURCE_KEY`,
  `BRIDGE_TRACKER_PROMOTE_TARGET_KEY` (connections.json keys, no URLs) and
  `BRIDGE_TRACKER_PROMOTE_TABLES` (the 11 tables, in copy order).

### src/actions/copyTablesActions.ts
- `copy_tables`: psql now runs with `-v ON_ERROR_STOP=1`; on failure both stdout and stderr are
  parsed, and a failure with no recognisable ERROR line still logs an ERROR. Previously psql
  errors went to stderr only and the copy could report success.
- Side effect for the existing Copy Tables tab: a copy that also creates the table (target
  table missing) now stops at its first SQL error rather than carrying on past it.

### src/actions/bridgeTrackerPromoteActions.ts (new)
- `promote_table` — existing `truncate_table` then existing `copy_tables` for one table; returns
  success / rowsCopied (from psql's COPY line) / first error message / logs.
- `fetch_max_se_date` — `to_char(MAX(se_date), 'YYYY-MM-DD')` from `tse_sessions` (text, so no
  timezone shift), logged like the other URL-based reads.
- `promote_log` — `write_logging` with `lg_functionname: 'promote_bridge_tracker'` for the run's
  start and outcome lines. Planned `stage` param dropped — the stage is part of `msg`.

### src/components/BridgeTrackerPromoteConn.tsx (new)
- Fixed From/To display (no pickers); warns if either connection key is missing.
- Check: `compare_tables` filtered to the 11 tables; any non-identical (or missing) table is
  shown with `lineDiff`/`DiffPreBlock` (always expanded, no clickable span) and Copy stays
  disabled. Otherwise one table shows local / prod rows, plus latest se_date both sides
  (local shown green when newer).
- Copy to Prod: `MyConfirmDialog` (FROM/TO, se_dates, replace warning) → start log → per table
  `promote_table` with status Waiting / Copying / Done / Error → stops at first failure and
  shows the table + error → re-counts both sides (`fetchTableCountsFromUrl`) → Local after /
  Prod after / OK or MISMATCH → outcome log ('E' on a failure or any mismatch).
- After a run Copy is disabled again until a new Check.
- Controls: MyButton, MyConfirmDialog, MyHelp only; tables are plain markup.

### src/components/DatabaseToolsConn.tsx
- New `promote` tab "Bridge Tracker → Prod" after Copy Tables.

### .claude/CLAUDE.md
- Architecture: new component, actions file and constants file.

### src/components/CopyTableConn.tsx (step 8)
- `performTruncate` / `performDrop` no longer `await handleRefresh()` (full `compare_tables`:
  two sequential pg_dumps + 8 new-connection metadata queries = 10+ seconds). On success they
  call new helpers instead:
  - `applyTruncateToRow` — target count 0; target seq / max id / size blanked (not guessed)
  - `applyDropToRows` — row becomes Source Only with all target values and target DDL cleared,
    or is removed if it was Target Only; closes its diff panel if open
- Load / Refresh and the Copy / Fix / Vacuum refreshes are unchanged.

### Verification
- `npx tsc --noEmit` clean.

## Testing
- [ ] Open the dbadmin page, confirm a "Bridge Tracker → Prod" tab sits after "Copy Tables",
  showing From rs7-bridge-tracker Local / To the production label, with Copy to Prod disabled
- [ ] Click Check: all 11 tables listed with local and prod row counts, latest se_date for both
  sides, message "Check passed — 11 tables ready to copy", Copy to Prod enabled
- [ ] Confirm ts0_scraped, ts1_sessions, ts2_results and xlg_logging are not in the table
- [ ] Click Copy to Prod, check the dialog (FROM/TO, se_dates, replace warning), then Cancel —
  confirm nothing changed on prod (counts unchanged on a new Check)
- [ ] Click Copy to Prod and confirm: each row goes Waiting → Copying... → Done in order;
  tre_results (~360k rows) completes
- [ ] At the end: Rows copied filled in, Local after = Prod after with OK on every row, prod
  se_date now equals local
- [ ] Open https://rs7-bridge-tracker.vercel.app and confirm it shows the latest sessions
- [ ] On a prod table, Copy Tables tab → Tgt Seq shows no ⚠ (sequences reset to MAX)
- [ ] Logging tab: a `promote_bridge_tracker` start line, `truncate_table` + `copy_tables`
  lines per table, and a `promote_bridge_tracker` outcome line; no connection string anywhere
- [ ] Copy Tables tab still copies a table into an empty target as before
- [ ] Copy Tables tab: Drop a table that exists on both sides — "Running..." clears in about a
  second, the row turns Source Only with target columns showing —
- [ ] Copy Tables tab: Truncate a table — finishes quickly, target count shows 0, Tgt Seq /
  Tgt Size show — ; click Refresh and confirm the exact values appear
- [ ] Copy Tables tab: Drop a Target Only table — the row disappears
