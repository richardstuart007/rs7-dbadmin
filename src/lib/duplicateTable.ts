//==============================================================================================
//  1) DESCRIPTION
//    duplicateTable — makes a table in one database an exact copy of the same table in another:
//    structure, rows, indexes and sequence. The target table is dropped and created again.
//
//    Parameters:
//      sourceUrl, targetUrl — connection URLs (never logged)
//      table                — the table to duplicate
//      onProgress           — called with what is happening now and, during the load, the rows
//                             loaded so far (null at other times)
//      onStep               — called after each finished step: its dba_action text, when it
//                             began, the rows (load only) and the error text (failed steps)
//
//    Returns:
//      recs  — rows loaded, or null if the load was not reached
//      error — '' when every step worked, otherwise the failed step's error text
//
//  2) NOTES
//    Steps: export from source, drop on target, create and load, create indexes, reset sequence.
//    The export comes first, so nothing on the target is touched if the source cannot be read.
//    Dropping a table in application code is normally not allowed in this workspace. The user
//    approved it for this function only (2026-12-24). Never CASCADE: a table that a view
//    depends on is refused by Postgres and reported as a failed step.
//    There is no transaction: a load that fails leaves the target table missing or empty until
//    it is duplicated again (user decision, 2026-12-24).
//    Neon's direct host is always used: its pooled host drops the connection ("invalid server
//    parameter") at the SET lines pg_dump writes.
//    This file also holds compareDuplicates, toDirectUrl and redact. Server only.
//==============================================================================================

import { spawn } from 'child_process'
import { readFile, writeFile, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { createArbitraryClient, createArbitraryDb } from '@/src/lib/dbArbitrary'
import { DUPLICATE_ACTIONS, DUPLICATE_POLL_MS } from '@/src/lib/constants'

const PG_BIN_PATHS = [
  'C:\\Program Files\\PostgreSQL\\18\\bin',
  'C:\\Program Files\\PostgreSQL\\17\\bin',
  'C:\\Program Files\\PostgreSQL\\16\\bin',
  'C:\\Program Files\\PostgreSQL\\15\\bin',
]

export type DuplicateStep = {
  action:    string
  startedAt: number
  recs?:     number | null
  error?:    string | null
}

type PgResult = { ok: boolean; stdout: string; stderr: string }

type OnProgress = (progress: { step: string; recs: number | null }) => void

export async function duplicateTable({
  sourceUrl,
  targetUrl,
  table,
  onProgress,
  onStep,
}: {
  sourceUrl:  string
  targetUrl:  string
  table:      string
  onProgress: OnProgress
  onStep:     (step: DuplicateStep) => Promise<void>
}): Promise<{ recs: number | null; error: string }> {
  const source    = stripUnsupportedParams(toDirectUrl(sourceUrl))
  const target    = stripUnsupportedParams(toDirectUrl(targetUrl))
  const stamp     = Date.now()
  const dataFile  = join(tmpdir(), `duplicate_${table}_${stamp}_data.sql`)
  const indexFile = join(tmpdir(), `duplicate_${table}_${stamp}_indexes.sql`)
  let recs: number | null = null

  try {
    //
    //  1. Export: structure and rows in one file, indexes and keys in another
    //
    onProgress({ step: 'exporting from source', recs: null })
    let startedAt    = Date.now()
    const dumpArgs   = ['--no-owner', '--no-acl', '-t', `public."${table}"`]
    const dataDump   = await runPg('pg_dump', [...dumpArgs, '--section=pre-data', '--section=data', '-f', dataFile, source])
    const indexDump  = dataDump.ok ? await runPg('pg_dump', [...dumpArgs, '--section=post-data', '-f', indexFile, source]) : dataDump
    if (!indexDump.ok) {
      const error = errorText(indexDump)
      await onStep({ action: DUPLICATE_ACTIONS.EXPORT_FAILED, startedAt, error })
      return { recs, error }
    }
    await cleanDumpFile(dataFile)
    await cleanDumpFile(indexFile)
    await onStep({ action: DUPLICATE_ACTIONS.EXPORTED, startedAt })

    //
    //  2. Drop the target table, if it is there
    //
    onProgress({ step: 'dropping on target', recs: null })
    startedAt     = Date.now()
    const dropped = await runPg('psql', ['-v', 'ON_ERROR_STOP=1', target, '-c', `DROP TABLE IF EXISTS public."${table}"`])
    if (!dropped.ok) {
      const error = errorText(dropped)
      await onStep({ action: DUPLICATE_ACTIONS.DROP_FAILED, startedAt, error })
      return { recs, error }
    }
    await onStep({ action: DUPLICATE_ACTIONS.DROPPED, startedAt })

    //
    //  3. Create it and load the rows, reporting the rows loaded so far while psql runs
    //
    onProgress({ step: 'creating and loading on target', recs: 0 })
    startedAt     = Date.now()
    const tracker = { active: true }
    void trackRecsLoaded(table, target, tracker, onProgress)
    const loaded  = await runPg('psql', ['-v', 'ON_ERROR_STOP=1', target, '-f', dataFile])
    tracker.active = false
    if (!loaded.ok) {
      const error = errorText(loaded)
      await onStep({ action: DUPLICATE_ACTIONS.LOAD_FAILED, startedAt, error })
      return { recs, error }
    }
    recs = parseRecsLoaded(loaded.stdout)
    await onStep({ action: DUPLICATE_ACTIONS.LOADED, startedAt, recs })

    //
    //  4. Create every index and key the source table has
    //
    onProgress({ step: 'creating indexes on target', recs: null })
    startedAt     = Date.now()
    const indexed = await runPg('psql', ['-v', 'ON_ERROR_STOP=1', target, '-f', indexFile])
    if (!indexed.ok) {
      const error = errorText(indexed)
      await onStep({ action: DUPLICATE_ACTIONS.INDEXES_FAILED, startedAt, error })
      return { recs, error }
    }
    const indexNames = await fetchIndexNames(target, [table])
    await onStep({ action: `${DUPLICATE_ACTIONS.INDEXED}: ${indexNames[table]?.length ?? 0}`, startedAt })

    //
    //  5. Reset the sequence to the highest id, if the table has one
    //
    onProgress({ step: 'resetting the sequence', recs: null })
    startedAt      = Date.now()
    const sequence = await resetSequence(target, table)
    if (sequence.error) {
      await onStep({ action: DUPLICATE_ACTIONS.SEQUENCE_FAILED, startedAt, error: sequence.error })
      return { recs, error: sequence.error }
    }
    if (sequence.found) await onStep({ action: DUPLICATE_ACTIONS.SEQUENCE, startedAt })
    return { recs, error: '' }
  } finally {
    await rm(dataFile, { force: true })
    await rm(indexFile, { force: true })
  }
}

//----------------------------------------------------------------------------------
//  fetchMissingIndexes — the source indexes and keys that do not exist on the target
//  Params:  sourceUrl, targetUrl — connection URLs; tables — the tables to compare
//  Returns: table → missing index names (empty when none are missing). Throws if either
//           side cannot be read.
//----------------------------------------------------------------------------------
export async function fetchMissingIndexes(sourceUrl: string, targetUrl: string, tables: string[]): Promise<Record<string, string[]>> {
  const [sourceNames, targetNames] = await Promise.all([
    fetchIndexNames(toDirectUrl(sourceUrl), tables),
    fetchIndexNames(toDirectUrl(targetUrl), tables),
  ])
  const missing: Record<string, string[]> = {}
  for (const table of tables) {
    const onTarget = targetNames[table] ?? []
    missing[table] = (sourceNames[table] ?? []).filter(indexname => !onTarget.includes(indexname))
  }
  return missing
}

//----------------------------------------------------------------------------------
//  fetchIndexNames — every index name per table, primary keys included
//  Params:  url — connection URL; tables — the tables to read
//  Returns: table → index names; a table with none is left out
//----------------------------------------------------------------------------------
async function fetchIndexNames(url: string, tables: string[]): Promise<Record<string, string[]>> {
  const db     = createArbitraryDb(url)
  const result = await db.query({
    query:  `SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    params: [tables],
  })
  const names: Record<string, string[]> = {}
  for (const row of result.rows) names[row.tablename] = [...(names[row.tablename] ?? []), row.indexname]
  return names
}

//----------------------------------------------------------------------------------
//  cleanDumpFile — removes two kinds of line pg_dump writes: a setting older servers do not
//  know, and the sequence value (reset from the rows afterwards). Matches whole statements
//  only, so rows that happen to contain these words are kept.
//  Params: file — the dump file, rewritten in place
//----------------------------------------------------------------------------------
async function cleanDumpFile(file: string): Promise<void> {
  const text    = await readFile(file, 'utf8')
  const cleaned = text
    .split('\n')
    .filter(line => !/^SET transaction_timeout = /.test(line))
    .filter(line => !/^SELECT pg_catalog\.setval\(/.test(line))
    .join('\n')
  await writeFile(file, cleaned, 'utf8')
}

//----------------------------------------------------------------------------------
//  resetSequence — sets a table's sequence to MAX(id), same SQL as repair_sequences in
//  copyTablesActions.ts
//  Params:  targetUrl — target URL; table — the table
//  Returns: found — whether the table has a sequence; error — '' when it worked
//----------------------------------------------------------------------------------
async function resetSequence(targetUrl: string, table: string): Promise<{ found: boolean; error: string }> {
  const column = await runPg('psql', [
    targetUrl, '-t', '-c',
    `SELECT attname FROM pg_attribute JOIN pg_class ON pg_class.oid = pg_attribute.attrelid WHERE relname = '${table}' AND attnum > 0 AND NOT attisdropped AND pg_get_serial_sequence('public.${table}', attname) IS NOT NULL ORDER BY attnum LIMIT 1`,
  ])
  if (!column.ok) return { found: false, error: errorText(column) }
  const colName = column.stdout.trim()
  if (!colName) return { found: false, error: '' }

  const reset = await runPg('psql', [
    targetUrl, '-c',
    `SELECT setval(pg_get_serial_sequence('public.${table}', '${colName}'), GREATEST(COALESCE(MAX("${colName}"), 0), 1), COALESCE(MAX("${colName}"), 0) > 0) FROM public."${table}"`,
  ])
  const result = { found: true, error: reset.ok ? '' : errorText(reset) }
  return result
}

//----------------------------------------------------------------------------------
//  trackRecsLoaded — reports the rows loaded so far, read from Postgres's own copy-progress
//  view. Display only: any failure is ignored and never affects the copy.
//  Params: table — the table loading; targetUrl — target URL; tracker — set active to false
//          to stop; onProgress — as duplicateTable
//----------------------------------------------------------------------------------
async function trackRecsLoaded(table: string, targetUrl: string, tracker: { active: boolean }, onProgress: OnProgress): Promise<void> {
  const client = createArbitraryClient(targetUrl)
  //
  //  Without a listener, a dropped connection would be an unhandled error and stop the server
  //
  client.on('error', () => { tracker.active = false })
  try {
    await client.connect()
    while (tracker.active) {
      const result = await client.query(
        'SELECT tuples_processed FROM pg_stat_progress_copy WHERE relid = to_regclass($1)',
        [`public."${table}"`]
      )
      const tuples_processed = result.rows[0]?.tuples_processed as string | undefined
      if (tracker.active && tuples_processed !== undefined) {
        onProgress({ step: 'creating and loading on target', recs: Number(tuples_processed) })
      }
      await new Promise(resolve => setTimeout(resolve, DUPLICATE_POLL_MS))
    }
  } catch {
    //
    //  The count simply stops moving; the timer and steps still show progress
    //
  } finally {
    await client.end().catch(() => {})
  }
}

//----------------------------------------------------------------------------------
//  runPg — runs psql or pg_dump without blocking the server
//  Params:  exe — the program; args — its arguments (passed directly, no shell)
//  Returns: ok — true when it exited with code 0; stdout, stderr — its output
//----------------------------------------------------------------------------------
async function runPg(exe: 'psql' | 'pg_dump', args: string[]): Promise<PgResult> {
  const augmentedPath = [...PG_BIN_PATHS, process.env.PATH ?? ''].join(';')
  const result = await new Promise<PgResult>(resolve => {
    const child = spawn(exe, args, { env: { ...process.env, PATH: augmentedPath }, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (text: string) => { stdout += text })
    child.stderr.on('data', (text: string) => { stderr += text })
    child.on('error', error => resolve({ ok: false, stdout, stderr: `${exe} could not be run: ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}` }))
    child.on('close', code => resolve({ ok: code === 0, stdout, stderr }))
  })
  return result
}

//----------------------------------------------------------------------------------
//  parseRecsLoaded — total rows from psql's "COPY <n>" lines
//  Params:  stdout — psql output
//  Returns: the row count (0 when there is no COPY line)
//----------------------------------------------------------------------------------
function parseRecsLoaded(stdout: string): number {
  const matches = [...stdout.matchAll(/^COPY (\d+)/gm)]
  const recs    = matches.reduce((sum, match) => sum + parseInt(match[1], 10), 0)
  return recs
}

//----------------------------------------------------------------------------------
//  errorText — what a failed psql / pg_dump reported, with any password removed
//  Params:  result — the failed run
//  Returns: the error text, never empty
//----------------------------------------------------------------------------------
function errorText(result: PgResult): string {
  const text = redact(result.stderr.trim()) || 'Failed with no error text'
  return text
}

//----------------------------------------------------------------------------------
//  redact — removes the user and password from any database URL in a text
//  Params:  text — any text
//  Returns: the text with each 'user:password' replaced by '***'
//----------------------------------------------------------------------------------
export function redact(text: string): string {
  const redacted = text.replace(/:\/\/[^@\s]*@/g, '://***@')
  return redacted
}

//----------------------------------------------------------------------------------
//  stripUnsupportedParams — removes query params unsupported by psql / pg_dump
//  Params:  url — connection URL
//  Returns: the url without its timezone parameter
//----------------------------------------------------------------------------------
function stripUnsupportedParams(url: string): string {
  const cleanUrl = url.replace(/[&?]timezone=[^&]*/g, '')
  return cleanUrl
}

//----------------------------------------------------------------------------------
//  toDirectUrl — swaps Neon's pooled host for its direct one; other URLs are unchanged
//  Params:  url — connection URL
//  Returns: the url with '-pooler' removed from a Neon host name
//----------------------------------------------------------------------------------
export function toDirectUrl(url: string): string {
  const directUrl = url.replace(/-pooler(\.[^/@]*\.neon\.tech)/, '$1')
  return directUrl
}
