# PLAN_bridge-tracker-copy-progress — rs7-dbadmin

## Title
Bridge Tracker → Prod: live progress, step log, action history table, one copy at a time, reload-safe

## Background
- The Copy button is already disabled during a run, but it doesn't look it: `MyButton` fades only on
  `aria-disabled`, and the tab passes plain `disabled`.
- The browser drives the table loop, so closing or reloading the page leaves the remaining tables
  uncopied. A second browser tab can start its own copy.
- `copy_tables` / `truncate_table` use `execSync` / `spawnSync`, which block the dev server, so the
  page cannot ask for progress while a table is copying.

## Step log (the table shown on the page)
One line per completed step, oldest first, added as each step finishes:

| No. | Time     | Table        | Step                            | Rows   | Took |
|-----|----------|--------------|---------------------------------|--------|------|
| 1   | 10:15:02 |              | Process started                 |        |      |
| 2   | 10:15:03 | tpl_players  | Truncated on prod               |        | 1s   |
| 3   | 10:15:04 | tpl_players  | Exported from local             |        | 1s   |
| 4   | 10:15:07 | tpl_players  | Loaded to prod                  | 1,234  | 3s   |
| 5   | 10:15:08 | tpl_players  | Sequence reset                  |        | 1s   |
| ... | ...      | (each table) | (same four steps)               |        |      |
| n-1 | 10:22:40 |              | Row counts checked: 0 mismatches |       | 2s   |
| n   | 10:22:40 |              | Process completed               |        | 7m 38s |

- A table with no sequence has no "Sequence reset" line.
- On a failure, the failing step is logged in red with its error text, the row counts are still
  checked, and the last line is "Process stopped at <table>" instead of "Process completed".
- The step in progress is shown above the table, not in it: the table lists only finished steps.

## History table — `tdba_log` (dbadmin's own local database, `rs7_dbadmin`)
A plain record of what dbadmin has done, to which database: one row per finished action, in the order
it happened. Unlike `tpip_pipelinelog` there is no fixed order, so no step, sub-step or batch columns.
Actions done together share a group number; a single action is a group of one.

| Column            | Type                     | Holds                                                  |
|-------------------|--------------------------|--------------------------------------------------------|
| `dba_dbaid`       | integer identity, key    | row id, also gives the order                           |
| `dba_group`       | integer                  | group number: highest so far + 1 for each new group    |
| `dba_group_name`  | varchar(64)              | what the group was, e.g. `Bridge Tracker → Prod`       |
| `dba_action`      | varchar(64)              | what was done, e.g. `Truncated`, `Process completed`   |
| `dba_source`      | varchar(64), optional    | connection key read from, e.g. `rs7-bridge-tracker.local` |
| `dba_target`      | varchar(64)              | connection key changed, e.g. `rs7-bridge-tracker.production` |
| `dba_table`       | varchar(64), optional    | table acted on                                         |
| `dba_recs`        | integer, optional        | rows affected, where known                             |
| `dba_duration_ms` | integer                  | how long it took                                       |
| `dba_error`       | text, optional           | error text; empty means it worked                      |
| `dba_created`     | timestamp with time zone | when it finished                                       |

- Naming checked with the `db-naming` skill: `t` + `dba` + `_log`; every column is `dba_` + name;
  key `dba_dbaid`; `dba` (database admin) is not used anywhere else in `scripts/schema.sql`; no foreign keys.
- Code uses the same names: rows loaded from the table are `logs`, query results keep the full
  column names with no `AS` aliases, and single values drop only the prefix (`group`, `group_name`,
  `action`, `source`, `target`, `recs`, `duration_ms`), never invented names such as `runId` or `rowCount`.
- Never holds URLs or passwords. Checks and compares are not recorded, only changes.
- This plan records the Bridge Tracker → Prod copy only. Recording the other tabs' actions (copy,
  truncate, drop, backup, restore, sequence reset, vacuum) and a History tab are a follow-up plan.

## Values
- Progress refresh: every 1 second (`BRIDGE_TRACKER_PROMOTE_POLL_MS = 1000`, new constant in
  `src/lib/constants.ts`; no existing constant covers it).

## Design choices
- **Copy Tables tab unchanged.** The run gets its own non-blocking versions of the truncate, export,
  load and sequence steps, using the same commands and checks as `copyTablesActions.ts` (including
  the skip-if-not-empty check, `ON_ERROR_STOP=1` and the filtered dump lines). The cost is two
  versions of those steps; the alternative is converting the shared ones, which also changes the
  Copy Tables tab.
- **The step log is read from `tdba_log`**, so it survives a page reload and a dev server restart.
  Only the live part (current table and step, rows loaded so far, the lock) is held in server memory, on
  `globalThis` so a code reload in dev doesn't lose it.
- **A dev server restart still interrupts the copy.** That group then has no "Process completed" or
  "Process stopped" row and is shown as "Did not finish"; run Check and Copy again.
- **No history, no copy:** if the "Process started" row can't be written, the copy refuses to start.
  If a later history write fails, the copy carries on (stopping would leave prod part-copied) and the
  page shows a warning.
- **The lock covers this dev server only**, which is enough because rs7-dbadmin runs only on this PC.
- Error text never includes the command line, because that contains the database password.

## Plan
- [x] Verify first, on **prod** (read-only): `pg_stat_progress_copy` can be read through the Neon
      connection and the Postgres version supports `tuples_processed` (14 or later). If not, stop and
      agree another way to show rows loaded.
- [x] `scripts/schema.sql`: add `tdba_log`.
- [x] User runs the `CREATE TABLE` SQL (given in chat) in pgAdmin on the local `rs7_dbadmin` database.
- [x] `src/lib/constants.ts`: add `BRIDGE_TRACKER_PROMOTE_POLL_MS` and the group name
      `BRIDGE_TRACKER_PROMOTE_GROUP_NAME = 'Bridge Tracker → Prod'`.
- [x] New `src/actions/dbaLog.ts`, for any tab to use: start a group (allocate its number),
      write one action row, read a group's rows, read the latest group for a group name. Uses
      rs7-shared's `table_` functions, reads with `skipCache: true`. First confirm how
      `table_write` reports a failure, since "No history, no copy" depends on it.
- [x] New `src/lib/bridgeTrackerPromoteRun.ts`: the run state (running or finished, start and end
      time, current table and step, per-table rows, error) and the background run, which writes each
      finished step to `tdba_log`. For each
      table: truncate, export, load, reset sequence; stop at the first failure; then recount both
      sides and record the final line. Any unexpected error must also end the run, never leave it
      stuck as running.
- [x] `src/actions/bridgeTrackerPromoteActions.ts`: add an action that starts a run (refused if one is
      already running) and one that returns the current state, including rows loaded so far for the
      table being loaded. Remove `promote_table` once nothing uses it. Keep the existing start and
      outcome log lines; the polling reads write no log lines.
- [x] `BridgeTrackerPromoteConn.tsx`: Copy starts the server run and the page then polls it. On page
      open, pick up a run that is in progress, or show the latest one from `tdba_log`. Copy still needs a
      clean Check first.
- [x] Show live progress: elapsed timer, "Table 3 of 11: tre_results, loading, 12,000 of 45,000
      rows". The total is the local row count from Check.
- [x] Add the step log table as its own component, `PromoteStepLog.tsx`, below the existing per-table
      counts.
- [x] Pass `aria-disabled` with `disabled` on Check and Copy so they fade when unavailable. Both are
      unavailable while any run is in progress, including one started in another browser tab.
- [x] Update the tab's Help text, the file headers, and `.claude/CLAUDE.md` (Architecture list; `POSTGRES_URL` is
      now required for the Bridge Tracker copy, not optional).
- [x] `npx tsc --noEmit` passes.

### From testing, 2026-12-24 (first copy failed: "Load to prod failed, invalid server parameter")
The connection was dropped at the line after `set_config('search_path', '', false)` in the export.
Prod's address is Neon's pooled one (`-pooler`). `tpl_players` on prod was left empty.
- [x] Connect to prod through Neon's direct address (the same host without `-pooler`) for the copy,
      even if `connections.json` has the pooled one.
- [x] Remove the Check button and the schema comparison from the tab (user: not needed). Copy to Prod is
      available straight away: Copy to Prod, then Yes. The server counts the local rows at the start, for
      the "rows loaded of total" progress. The row counts at the end stay (OK / MISMATCH per table).
- [x] Update the Help text, file headers, `.claude/CLAUDE.md` and the Testing list to match.

### Duplicate a table between databases (agreed 2026-12-24)
One shared function makes a target table an exact copy of the source table: structure, rows, indexes
and sequence. It replaces the truncate-and-load steps in the Bridge Tracker copy, and is also available
for a single table on the Copy Tables tab. Nothing existing does this: `table_duplicate_url` (Backup
tab) and rs7-shared's `table_duplicate` use `CREATE TABLE ... LIKE`, which works only inside one
database, copies no rows and does not keep the index names.
- [x] Check bridge-tracker prod first (read-only) for views that depend on the 11 tables, indexes that
      exist only on prod, and permissions given to other users. Stop and show the user if there are any.
- [x] New `src/lib/duplicateTable.ts`: `duplicateTable`, moved out of `bridgeTrackerPromoteRun.ts` and
      changed to drop and create. Steps: Exported from source, Dropped on target, Created and loaded to
      target (rows), Indexes created (how many), Sequence reset. No CASCADE. Always uses Neon's direct
      host. Reports each step so the caller can show progress and record it in `tdba_log`.
- [x] Required by the user: every index and primary key on the source table is created on the target. The
      index names are compared as well as the row counts, so a missing index shows as a MISMATCH.
- [x] Bridge Tracker → Prod: use `duplicateTable` for each of the 11 tables.
- [x] Copy Tables tab: a Duplicate button on each row, beside Truncate and Drop, with a confirm box that
      names the source, the target and the table. Recorded in `tdba_log` with group name `Duplicate`.
- [x] Dropping tables in application code is a user-approved exception for `duplicateTable` only.
- [x] Update the Help text on both tabs, `.claude/CLAUDE.md` and the Testing list.

Decided by the user: no protection against a failed load leaving a prod table empty. The counts at the
end show it, and the table can then be copied on its own from the Copy Tables tab.

## Changes
Describes the final code. Some earlier steps in the Plan (Check, truncate, `bridgeTrackerPromoteRun.ts`,
`PromoteStepLog.tsx`, "on prod / from local" step names) were replaced later the same day.

### Checked before coding
- Bridge-tracker **prod** (read-only): Postgres 17.12, `pg_stat_progress_copy` readable. The 11 tables
  have no dependent views, foreign keys, triggers, policies or permissions for other users, and the same
  21 indexes as local.
- Bridge-tracker **local** (read-only): `pg_dump` exports all 21 indexes.

### scripts/schema.sql
- Added `tdba_log`, the history of what dbadmin has done, to which database.

### src/lib/constants.ts
- Added `BRIDGE_TRACKER_PROMOTE_GROUP_NAME`, `DUPLICATE_GROUP_NAME`, `DUPLICATE_POLL_MS` (1000) and
  `DUPLICATE_ACTIONS` (the step texts).

### src/actions/dbaLog.ts (new)
- Starts a group, writes a row, reads a group, finds the latest group for a name.

### src/lib/duplicateTable.ts (new)
- Makes one table an exact copy between two databases: export, drop, create and load, indexes, sequence.
  Never CASCADE. Always uses Neon's direct host. Success is judged by the exit code. User names and
  passwords are removed from error text.

### src/lib/duplicateRun.ts (new)
- Runs `duplicateTable` for one or more tables in the background, one run at a time for all of dbadmin,
  recording each finished step in `tdba_log`. Ends by comparing row counts and index names; a table that
  cannot be counted is a mismatch, never a match.

### src/actions/duplicateActions.ts, src/components/useDuplicateRun.ts, DuplicateProgress.tsx, DuplicateStepLog.tsx (new)
- Start a run, follow it, and show its progress and steps. Shared by both tabs instead of being written
  twice. Not itemised in the plan beforehand.

### src/components/BridgeTrackerPromoteConn.tsx
- Copy to Prod duplicates the 11 tables. Check, the schema comparison and the before-copy prod count are
  gone. The button fades when unavailable. The latest se_date is shown after the copy.

### src/components/CopyTableConn.tsx
- Duplicate button on each row whose table exists in the source, with a confirm box, live progress and the
  step table. The row is updated when it finishes. The tab's other actions are disabled while it runs.

### src/actions/bridgeTrackerPromoteActions.ts
- `promote_table` and `promote_log` removed; `fetch_max_se_date` stays.

### src/lib/dbArbitrary.ts, src/lib/format.ts (new)
- `createArbitraryClient` keeps one connection open for the rows-loaded count. `formatCount` moved out of
  the tab, plus `formatDuration`.

### connections.json, .claude/CLAUDE.md (not in git)
- The `rs7-bridge-tracker` production URL uses the direct host. Notes updated to match.

## Testing
Bridge Tracker → Prod:
- [ ] Open the tab: no Check button, Copy to Prod is solid red, and the failed copy (copy 1) is listed as
      "Stopped"
- [ ] Click Copy to Prod and choose Yes: the button fades, the timer moves every second, and the current
      table and step are shown
- [ ] For tpl_players the steps are: Exported from source, Dropped on target, Created and loaded to target
      (with a row count), Indexes created: 3, Sequence reset
- [ ] During a large table (e.g. tre_results), the rows-loaded number climbs
- [ ] Reload the page during the copy: the progress and all the steps come back
- [ ] At the end: every table shows OK, and the last two steps are "Rows and indexes checked: 0 mismatches"
      and "Process completed"
- [ ] Open https://rs7-bridge-tracker.vercel.app and confirm the players are back

Copy Tables:
- [ ] Source rs7-bridge-tracker Local, target rs7-bridge-tracker Production, Load Tables: each row has a
      Duplicate button beside Truncate and Drop
- [ ] Duplicate a small table (e.g. tcl_clubs): the confirm box names the table, source and target; the
      steps appear; the row ends as Identical with matching counts
- [ ] While it runs, the other buttons are disabled, and Copy to Prod on the other tab is refused with
      "another copy is already running"

History:
- [ ] Restart the dev server and reopen the Bridge Tracker → Prod tab: the steps of the last copy are listed
- [ ] In pgAdmin, `tdba_log` in the local `rs7_dbadmin` database has one `dba_group` for each click
