# PLAN_history-tab — rs7-dbadmin

## Title
Record the other actions in tdba_log, with a History tab

## Background
`tdba_log` already records Bridge Tracker → Prod and the Duplicate button. The other actions that change
a database leave no lasting record. No change to the table is needed, so there is no SQL to run.

## What gets recorded
One click is one group. A click on several tables is one group with a row per table. A failed action is
recorded too, with its error text.

| Tab         | Button               | `dba_group_name`     | `dba_action`                             |
|-------------|----------------------|----------------------|------------------------------------------|
| Copy Tables | Copy n Tables        | Copy Tables          | Copied (rows), or Skipped                |
| Copy Tables | Truncate             | Truncate             | Truncated                                |
| Copy Tables | Drop                 | Drop                 | Dropped                                  |
| Copy Tables | Backup n             | Backup               | Backed up to `<backup table>`            |
| Copy Tables | Fix sequence         | Sequence reset       | Sequence reset                           |
| Copy Tables | Vacuum Full          | Vacuum               | Vacuumed                                 |
| Backup      | SeqReset (and ALL)   | Backup tab: SeqReset | Sequence reset                           |
| Backup      | Duplicate (and ALL)  | Backup tab: Duplicate | Empty backup created                    |
| Backup      | Clear (and ALL)      | Backup tab: Clear    | Truncated                                |
| Backup      | Copy (and ALL)       | Backup tab: Copy     | Truncated (if it had rows), Copied (rows) |
| Backup      | ToBase (and ALL)     | Backup tab: ToBase   | Truncated, Restored (rows), Sequence reset |
| Backup      | Drop (and ALL)       | Backup tab: Drop     | Dropped                                  |
| Backup      | Upload (and ALL)     | Backup tab: Upload   | Truncated (if it had rows), Uploaded (rows), Sequence reset |

Not recorded, because they change no database: Load Tables, Refresh, compares, Down (exports to a file)
and writing `schema.sql`. Truncating the log on the Logging tab is a rs7-shared component and is not
recorded either.

## Design choices
- These actions are recorded when they finish. If the record can't be saved, the action still stands and
  the page shows a warning. (Only Copy to Prod and Duplicate refuse to start without the history.)
- Group numbers are handed out one at a time by the server, so two clicks at the same moment can't share one.
- History rows are never deleted by the app, and the History tab is read-only.
- `dba_source` is filled only when rows come from another database; within one database it is the same as
  the target, so it is left empty.

## Plan
- [x] `src/lib/constants.ts`: add the group names and action texts above.
- [x] `src/actions/dbaLog.ts`: hand out group numbers one at a time, and let a group start without a
      "Process started" row.
- [x] Copy Tables tab (`copyTablesActions.ts`, `CopyTableConn.tsx`): record Copy, Truncate, Drop, Backup,
      Fix sequence and Vacuum. Pass the connection keys, never URLs.
- [x] Copy Tables tab: treat a failed connection as a failure. Truncate, Drop, Backup, Fix sequence and
      Vacuum only look for the word "error", so a connection that fails with "FATAL" is reported as success
      and would be recorded as success. Use the exit code, as Duplicate does.
- [x] Backup tab (`backupActions.ts`, `BackupConn.tsx`): record the seven actions above. An ALL click is one
      group.
- [x] Backup tab: report a failed Upload. `table_import_json` hides its errors and returns 0 rows, so a
      failure would be recorded as a successful upload of 0 rows.
- [x] New History tab (`HistoryConn.tsx`), placed before Logging: newest first, with group, date and time,
      group name, action, source, target, table, rows, duration and error. Failed rows in red.
- [x] History tab: a filter directly above each of these columns: group, group name, source, target, table.
      Real paging with rs7-shared's `fetchFiltered` / `fetchTotalPages` / `fetchTotalRows` and
      `MyPaginationFooter`, using its default rows per page. Reads never use the cache.
- [x] Reuse, not copy: share the row formatting with `DuplicateStepLog.tsx`, which shows the same rows.
- [x] Delete `src/app/api/copy/route.ts` (agreed by the user). Nothing in the app calls it, and it
      empties and refills tables (with CASCADE) without leaving any record.
- [x] Update the Help text, file headers and `.claude/CLAUDE.md`.
- [x] `npx tsc --noEmit` passes.

## Changes
### src/lib/constants.ts
- Group names and action texts for both tabs. Each action also has its own failed wording ("Copy failed"),
  as Duplicate already does, so a failed row does not read as if it worked.
- `DBA_ACTION_MAX_LENGTH` = 64, the size of the `dba_action` column; a longer text is cut to fit.
### src/actions/dbaLog.ts
- Group numbers are handed out one at a time. New `open_dba_group` starts a group without a first row.
  A click that ends up doing nothing leaves a gap in the numbers.
### src/lib/dbaRecord.ts (new)
- `runRecorded` does one action, times it and records it, worked or failed. Passwords in URLs are removed.
### src/actions/copyTablesActions.ts, src/components/CopyTableConn.tsx
- Copy, Truncate, Drop, Backup, Fix and Vacuum Full are recorded, using connection keys.
- psql's exit code decides whether an action worked, so a refused connection is now a failure.
- Copy: an unreadable target or a failed sequence reset now counts as an error. A failed sequence reset
  gets its own row. The password is removed from pg_dump's error text, which used to show the full command.
- Backup: the message says how many of the tables were backed up. A backup blocked because the name exists
  changes nothing and is not recorded.
### src/actions/backupActions.ts, src/components/BackupConn.tsx
- The seven actions are recorded; an ALL click is one group. `dba_table` is the table that was changed.
- Upload reports a missing or unreadable file and a failed insert.
- The row buttons and the ALL buttons now share one path. An ALL click lists the tables that failed; it used
  to say "done" regardless. If clearing the backup fails, Copy and Upload stop instead of adding rows to it.
### src/components/HistoryConn.tsx (new), src/components/DatabaseToolsConn.tsx
- History tab before Logging, reloaded on each visit. 20 rows per page (rs7-shared's default). Typing in a
  filter waits 2 seconds before searching, as on the Logging tab. The page count comes from
  `fetchTotalRows`, as on the Logging tab, so `fetchTotalPages` is not needed.
### src/lib/formatDbaLog.ts (new), src/components/DuplicateStepLog.tsx, src/lib/format.ts
- Row formatting shared by the step log and the History tab.
### src/app/api/copy/route.ts
- Deleted: nothing called it, and it emptied tables without leaving a record.

## Testing
- [ ] History tab: opens on the newest rows and shows the earlier Bridge Tracker copies, the failed one in red.
- [ ] History tab: type in the Table box, wait 2 seconds, and only matching rows remain. Change page and rows
      per page.
- [ ] Copy Tables, with a local database as target: Backup a small table, then Truncate and Drop the backup.
      Each appears on the History tab as its own group.
- [ ] Copy Tables: Copy two tables, one of which has rows on the target. One group, with one row Copied and
      one Skipped.
- [ ] Copy Tables: Duplicate a small table to a local target. The step log looks as before.
- [ ] Backup tab, on a local database with an unused prefix: Duplicate, Copy, then Drop one table. Each works
      and appears on the History tab.
- [ ] Backup tab: an ALL button (for example Dup ALL with an unused prefix) makes one group with a row per
      table. Drop ALL removes the backups again.
