# PLAN_rs7-setup — rs7-dbadmin

## Title
rs7 setup — rs7-dbadmin as a fresh copy of next-dbadmin

## Plan
- [x] 3) Git and GitHub — check gh auth, check repo exists, then git init -b main, gh repo create richardstuart007/rs7-dbadmin --private --source . --remote origin, git remote -v. No commit until step 10.
- [x] 4) Databases & .env — STOP: user runs in pgAdmin (nothing connected to local_dbAdmin):
  CREATE DATABASE "rs7-dbadmin" TEMPLATE "local_dbAdmin";
  Then: .env.locallocal POSTGRES_URL → rs7-dbadmin; remove POSTGRES_DATABASE/USER/HOST/PASSWORD if unused; remove PORT=4010 from .env and .env.locallocal.
- [x] 5) Update shared references — read-only audit table (nextjs-shared, C:\claude\github, old project names/repos, *.vercel.app, DB names in .env files, connections.json masked). STOP for "decide" items. Then: nextjs-shared → rs7-shared (imports, package.json dep github:richardstuart007/rs7-shared, transpilePackages, Tailwind @source, comments); package.json name → rs7-dbadmin; .claude/CLAUDE.md updated, "## Outstanding items" removed; C:\claude\github → C:\claude\rs7; comments naming old projects updated.
  Agreed (2026-12-09):
  - [x] 5a) connections.json: local entries renamed (keys/labels/DB) — chess→rs7-chess, chessMasters→rs7-chess_masters, next-bridgeschool→rs7-bridgeschool, next-bridge→rs7-bridge-tracker, infostore→rs7-infostore; add rs7-bristol-house local. All production entries removed (D2).
  - [x] 5b) src/lib/schemaPaths.ts: GITHUB_ROOT ('C:\Users\richa\github', dead) → RS7_ROOT = 'C:\claude\rs7' (D3 + D4 rename agreed).
  - [x] 5c) nextjs-shared → rs7-shared everywhere (package.json dep, next.config transpilePackages, globals.css @source, 28 imports, comments); package.json name → rs7-dbadmin; connections.ts example comment → rs7-chess.local; .claude/CLAUDE.md title/references.
- [x] 6) Project .gitignore — project-specific only: .env* backstop + connections.json; untrack AGENTS.md if tracked.
- [x] 7) Replace .env with .env.locallocal (Claude runs Copy-Item, then Compare-Object, reports result).
- [x] 8) #reinstall — confirm installed rs7-shared commit matches latest on GitHub.
- [x] 8a) (found in testing) xlg_logging in rs7-dbadmin had the old 6-column shape; rs7-shared's write_logging needs lg_level, lg_isupdate, lg_dbkey, lg_table, lg_sql_raw, lg_sql_params, lg_sql_readable → every log write failed ("column lg_dbkey does not exist"). Fix: user ran manual DROP + CREATE of xlg_logging from rs7-shared's definition (confirmed run 2026-12-09); scripts/schema.sql updated to match.
- [x] 8b) (found in testing) connections.json (user-edited): bridge-tracker's production entry sat at top level as key "production" instead of inside "rs7-bridge-tracker" → silently skipped by page.tsx. Moved inside rs7-bridge-tracker (user request). Re-added production entries keep old labels and point at the OLD live Neon DBs — user's call, left as-is.
- [x] 8c) (raised in testing) Chess databases clarified 2026-12-09: local rs7-chess and rs7-chess_masters DO exist (entries correct as-is). Until rs7 Neon chess databases exist, the production entries stay on the ORIGINAL Neon chess / chess masters databases (old live DBs) for testing. No change to connections.json.
- [x] 9) Test locally — DEFERRED by user decision 2026-12-10: full testing to be done once all rs7 databases exist (logged under Outstanding items in .claude/CLAUDE.md). Commit proceeds now.
- [x] 10) #commit — STOP: secrets check (git check-ignore .env .env.locallocal connections.json; git status --short), manual SQL confirmed; wait for user's #commit. Then commit, push, archive plan, verify on GitHub.

## Changes
### Git / GitHub (step 3)
- gh signed in as richardstuart007; repo did not exist. Ran git init -b main and gh repo create richardstuart007/rs7-dbadmin --private --source . --remote origin. origin → https://github.com/richardstuart007/rs7-dbadmin.git. Nothing committed.

### Database & .env (step 4)
- User ran CREATE DATABASE "rs7-dbadmin" TEMPLATE "local_dbAdmin" (confirmed 2026-12-09).
- .env.locallocal: POSTGRES_URL database local_dbAdmin → rs7-dbadmin. No POSTGRES_DATABASE/USER/HOST/PASSWORD lines were present.
- .env and .env.locallocal: removed PORT=4010 (nothing reads it; port comes from --port 4010 in the locallocal script).

### connections.json (step 5a, gitignored)
- Rewritten: six local-only entries keyed by rs7 project name (rs7-chess, rs7-chess_masters, rs7-bridgeschool, rs7-bridge-tracker, rs7-infostore, rs7-bristol-house), each pointing at the same-named local database; credentials/query strings carried over from the old local entries (rs7-bristol-house copied from chess's). All four production (old Neon) entries removed.

### src/lib/schemaPaths.ts (step 5b)
- GITHUB_ROOT ('C:\Users\richa\github', a dead path) renamed RS7_ROOT = 'C:\claude\rs7', so Schema Sync resolves C:\claude\rs7\<key>\scripts\schema.sql.

### package.json, next.config.mjs, src/app/globals.css, src/** (step 5c)
- package.json name → rs7-dbadmin; dependency nextjs-shared → "rs7-shared": "github:richardstuart007/rs7-shared".
- next.config.mjs transpilePackages and globals.css @source → rs7-shared.
- All nextjs-shared/... imports and comments in src/actions and src/components → rs7-shared/...
- src/types/connections.ts example-key comment → rs7-chess.local.

### .claude/CLAUDE.md (step 5c)
- Title → rs7-dbadmin; nextjs-shared → rs7-shared; added "Schema files" note (connection keys must match rs7 folder names). No Outstanding items section existed.

### .gitignore (step 6)
- Replaced with .env* backstop + connections.json only. AGENTS.md not present/tracked.

### .env (step 7)
- Copied .env.locallocal over .env; Compare-Object reported no differences.

### #reinstall (step 8)
- npm install OK (73 packages); rs7-shared forced fresh → version 2.1.99, commit 592f70e2 = latest main on GitHub. tsc --noEmit OK; next build OK.

### xlg_logging (step 8a)
- Manual SQL (user ran, confirmed 2026-12-09, rs7-dbadmin): DROP TABLE public.xlg_logging; CREATE TABLE public.xlg_logging with rs7-shared's 13 columns.
- scripts/schema.sql: xlg_logging definition updated to the same 13 columns/order; header comment next-db-admin → rs7-dbadmin.

### .claude/CLAUDE.md (step 9)
- Added "## Outstanding items" with the deferred rs7 setup testing (to run once all rs7 databases exist) and repointing the production entries to rs7 Neon databases.

### connections.json (step 8b, gitignored)
- Moved the stray top-level "production" entry inside "rs7-bridge-tracker" (next to local). No other entries changed.

## Testing
- [ ] (Deferred until all rs7 databases exist — see Outstanding items in .claude/CLAUDE.md)
- [ ] Page at http://localhost:4010 is styled correctly (rs7-shared Tailwind classes applied)
- [ ] Connection pickers list the six rs7 local entries (rs7-chess, rs7-chess_masters, rs7-bridgeschool, rs7-bridge-tracker, rs7-infostore, rs7-bristol-house) plus the production entries, grouped under their rs7 keys
- [ ] Selecting a LOCAL rs7 connection (e.g. rs7-chess) loads its table list / row counts
- [ ] Schema Sync for rs7-chess finds C:\claude\rs7\rs7-chess\scripts\schema.sql
- [ ] Logging tab: new xlg_logging rows land in rs7-dbadmin, not local_dbAdmin
- [ ] Production connections used only once they point at rs7 databases
