# rs7-dbadmin

Local-only database admin tool. Never deployed.

## Purpose

Copy tables between databases and compare schemas across projects.
All DB connections are defined in `connections.json` in the project root (gitignored).

## connections.json

Flat list of named connections — one entry per database environment:

```json
{
  "projectName": {
    "local":      { "url": "postgres://...", "label": "...", "colour": "green" },
    "production": { "url": "postgres://...", "label": "...", "colour": "red", "readonly": true }
  }
}
```

`connections.json` is gitignored. Never commit real URLs.

## Architecture

- `src/app/page.tsx` — server component: reads connections.json, passes ConnectionEntry[] to DatabaseToolsConn
- `src/components/DatabaseToolsConn.tsx` — tab container (Copy Tables / Schema Sync)
- `src/components/CopyTableConn.tsx` — table copy UI; calls server actions from rs7-shared/copyTables
- `src/components/SchemaSyncConn.tsx` — schema compare UI; calls compareDDLsFromUrls (pg_dump --schema-only per table)
- `src/components/BridgeTrackerPromoteConn.tsx` — "Bridge Tracker → Prod" tab: fixed-direction full replace of rs7-bridge-tracker prod from local (Check → confirm → truncate + copy_tables per table → OK/MISMATCH)
- `src/actions/bridgeTrackerPromoteActions.ts` — promote_table (truncate_table + copy_tables), fetch_max_se_date, promote_log
- `src/lib/constants.ts` — project constants (BRIDGE_TRACKER_PROMOTE_SOURCE_KEY / _TARGET_KEY / _TABLES)
- `src/components/ConnectionPicker.tsx` — dropdown for selecting a database connection
- `src/actions/schemaSyncActions.ts` — fetchTableCountsFromUrl server action (URL-based row counts)
- `src/types/connections.ts` — ConnectionEntry, Connection, ConnectionsFile types
- `src/app/api/copy/route.ts` — POST SSE route: accepts { sourceUrl, targetUrl, tables }
- `src/app/api/schema-compare/route.ts` — GET route: accepts url1, url2 query params

## rs7-shared suitability

SQL utility functions in this project accept a `url` parameter to connect to arbitrary databases. This makes them **ineligible for `rs7-shared`** — shared database functions use the project's configured connection, not a caller-supplied URL. Never propose moving a URL-accepting database function to `rs7-shared`.

## Schema files

Schema Sync reads/regenerates `C:\claude\rs7\<connection key>\scripts\schema.sql` (`src/lib/schemaPaths.ts`), so connection keys in `connections.json` must match rs7 project folder names (e.g. `rs7-chess`).

## Production

rs7-dbadmin is local only: it is never deployed (no Vercel). It reaches the production databases
only through the `production` entries in `connections.json`. Hosts and database names only below;
the URLs and passwords stay in `connections.json`.

| Connection key       | Production host                                                    | Database   |
|----------------------|--------------------------------------------------------------------|------------|
| `rs7-chess`          | `ep-cool-grass-atch2jgo-pooler.c-9.us-east-1.aws.neon.tech`        | `neondb`   |
| `rs7-chess_masters`  | `ep-flat-silence-avdi23au-pooler.c-11.us-east-1.aws.neon.tech`     | `neondb`   |
| `rs7-bridgeschool`   | `ep-dry-dew-a48su4hd-pooler.us-east-1.aws.neon.tech`               | `verceldb` |
| `rs7-bridge-tracker` | `ep-still-flower-amv17pyu-pooler.c-5.us-east-1.aws.neon.tech`      | `neondb`   |

- Production labels are `<key> Production`, matching the `<key> Local` labels.
- rs7-bridge-tracker's production database is filled by the "Copy rs7-bridge-tracker: local → prod"
  button (Bridge Tracker → Prod tab), a full replace from local.
- `rs7-infostore` and `rs7-bristol-house` have no production entry yet. They move to Vercel + Neon
  later.

## Key conventions

- POSTGRES_URL in `.env` is optional (used only for write_Logging; failures are silent)
- Do not add the `xlg_logging` table unless you have a local database to point to

## Outstanding items

- **rs7 setup testing (deferred 2026-12-10)** — once all rs7 databases exist (incl. rs7 Neon production), run the full test: page styled, pickers list the rs7 entries, opening each connection works, Schema Sync finds `C:\claude\rs7\<key>\scripts\schema.sql`, Logging tab shows new rows in rs7-dbadmin. Then repoint the `production` entries in `connections.json` from the old Neon databases to the rs7 ones and rename their labels.
