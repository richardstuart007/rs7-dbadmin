'use server'

import { execSync, spawnSync, ExecSyncOptions } from 'child_process'
import { writeFileSync, readFileSync, unlinkSync, existsSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { write_logging } from 'rs7-shared/write_logging'
import { compareDDLsFromUrls, fetchTableCountsFromUrl, fetchTableSequencesFromUrl, fetchTableMaxIdsFromUrl, fetchTableSizesFromUrl } from '@/src/actions/schemaSyncActions'
import type { TableStatus } from '@/src/actions/schemaUtils'
import { open_dba_group } from '@/src/actions/dbaLog'
import { recordAction, runRecorded } from '@/src/lib/dbaRecord'
import { redact } from '@/src/lib/duplicateTable'
import { COPY_TAB_GROUP_NAMES, DBA_ACTIONS } from '@/src/lib/constants'

const PG_BIN_PATHS = [
  'C:\\Program Files\\PostgreSQL\\18\\bin',
  'C:\\Program Files\\PostgreSQL\\17\\bin',
  'C:\\Program Files\\PostgreSQL\\16\\bin',
  'C:\\Program Files\\PostgreSQL\\15\\bin',
]

function execPg(cmd: string, options: ExecSyncOptions = {}) {
  const augmentedPath = [...PG_BIN_PATHS, process.env.PATH ?? ''].join(';')
  return execSync(cmd, { ...options, env: { ...process.env, PATH: augmentedPath } })
}

//----------------------------------------------------------------------------------
//  spawnPg — runs psql with the given arguments
//  Params:  args — psql arguments, the database URL first
//  Returns: stdout; error — '' when psql exited with 0, otherwise what it reported (a refused
//           connection says "FATAL", not "ERROR", so the text alone cannot be relied on)
//----------------------------------------------------------------------------------
function spawnPg(args: string[]): { stdout: string; error: string } {
  const augmentedPath = [...PG_BIN_PATHS, process.env.PATH ?? ''].join(';')
  const result = spawnSync('psql', args, {
    encoding: 'utf8',
    env: { ...process.env, PATH: augmentedPath }
  })
  const reported = (result.stderr ?? '').trim() || result.error?.message || 'psql failed with no error text'
  const error    = result.status === 0 ? '' : redact(reported)
  return { stdout: result.stdout ?? '', error }
}

//----------------------------------------------------------------------------------
//  runSql — runs one statement with psql
//  Params:  url — the database; sql — the statement
//  Returns: stdout; throws with the reported error if psql fails
//----------------------------------------------------------------------------------
function runSql(url: string, sql: string): string {
  const { stdout, error } = spawnPg([url, '-t', '-c', sql])
  if (error) throw new Error(error)
  return stdout
}

//----------------------------------------------------------------------------------
//  Types
//----------------------------------------------------------------------------------
export type CopyEvent = 'CREATE_TABLE' | 'COPY' | 'INDEX' | 'SEQUENCE' | 'ERROR' | 'BACKUP' | 'SKIPPED'

export type CopyLog = {
  event: CopyEvent
  detail: string
}

//
//  recorded, in every result below: false when the history (tdba_log) could not be saved
//
export type CopyResult = {
  success:  boolean
  logs:     CopyLog[]
  recorded: boolean
}

export type TableActionResult = {
  success:  boolean
  message:  string
  recorded: boolean
}

export type BackupResult = {
  conflicts: string[]
  logs: CopyLog[]
  recorded: boolean
}

export type TableComparisonRow = {
  table:         string
  status:        TableStatus
  sourceCount:   number | null
  targetCount:   number | null
  sourceNextSeq: number | null
  targetNextSeq: number | null
  sourceMaxId:   number | null
  targetMaxId:   number | null
  sourceDDL:     string | null
  targetDDL:     string | null
  sourceSize:    number | null
  targetSize:    number | null
}

//----------------------------------------------------------------------------------
//  stripUnsupportedParams — remove query params unsupported by psql / pg_dump
//----------------------------------------------------------------------------------
function stripUnsupportedParams(url: string): string {
  return url.replace(/[&?]timezone=[^&]*/g, '')
}

//----------------------------------------------------------------------------------
//  check_target_state — check existence and row count for each table in target
//  Throws if the target cannot be read
//----------------------------------------------------------------------------------
async function check_target_state(
  targetUrl: string,
  tables: string[]
): Promise<Record<string, { exists: boolean; count: number }>> {
  const cleanTarget = stripUnsupportedParams(targetUrl)
  const result: Record<string, { exists: boolean; count: number }> = {}

  for (const table of tables) {
    const existsOut = runSql(
      cleanTarget,
      `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = '${table}'`
    )
    const exists = parseInt(existsOut.trim(), 10) === 1

    if (!exists) {
      result[table] = { exists: false, count: 0 }
      continue
    }

    const countOut = runSql(cleanTarget, `SELECT COUNT(*) FROM "${table}"`)
    result[table] = { exists: true, count: parseInt(countOut.trim(), 10) || 0 }
  }

  return result
}

//----------------------------------------------------------------------------------
//  parsePsqlOutput — parse psql stdout into structured log entries
//----------------------------------------------------------------------------------
function parsePsqlOutput(output: string): CopyLog[] {
  const logs: CopyLog[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (/^CREATE TABLE/i.test(trimmed)) {
      logs.push({ event: 'CREATE_TABLE', detail: trimmed })
    } else if (/^COPY (\d+)/.test(trimmed)) {
      const match = trimmed.match(/^COPY (\d+)/)!
      logs.push({ event: 'COPY', detail: `${match[1]} rows copied` })
    } else if (/^CREATE INDEX/i.test(trimmed)) {
      logs.push({ event: 'INDEX', detail: trimmed })
    } else if (/ERROR/i.test(trimmed) && trimmed.length > 5) {
      logs.push({ event: 'ERROR', detail: trimmed })
    }
  }
  return logs
}

//----------------------------------------------------------------------------------
//  get_tables — return all user table names in the public schema for a given URL
//----------------------------------------------------------------------------------
export async function get_tables({
  url,
}: {
  url: string
  caller?: string
}): Promise<string[]> {
  try {
    const cleanUrl = stripUnsupportedParams(url)
    const output = execPg(
      `psql "${cleanUrl}" -t -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"`,
      { encoding: 'utf8' }
    ) as string
    return output
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0 && !line.startsWith('('))
  } catch {
    return []
  }
}

//----------------------------------------------------------------------------------
//  repair_sequences — reset every sequence column to MAX(col) so inserts don't collide
//  Searches all columns (not just attnum=1) so tables where the PK is not the first
//  column are handled correctly. Logs an error entry if repair fails.
//----------------------------------------------------------------------------------
async function repair_sequences(cleanTargetUrl: string, table: string): Promise<CopyLog[]> {
  const logs: CopyLog[] = []
  try {
    const stdout = runSql(
      cleanTargetUrl,
      `SELECT attname FROM pg_attribute JOIN pg_class ON pg_class.oid = pg_attribute.attrelid WHERE relname = '${table}' AND attnum > 0 AND NOT attisdropped AND pg_get_serial_sequence('public.${table}', attname) IS NOT NULL ORDER BY attnum LIMIT 1`
    )
    const colName = stdout.trim()
    if (!colName) return logs

    runSql(
      cleanTargetUrl,
      `SELECT setval(pg_get_serial_sequence('public.${table}', '${colName}'), GREATEST(COALESCE(MAX("${colName}"), 0), 1), COALESCE(MAX("${colName}"), 0) > 0) FROM public."${table}"`
    )
    logs.push({ event: 'SEQUENCE', detail: `${table} — sequence repaired` })
  } catch (error) {
    logs.push({ event: 'ERROR', detail: `${table} — sequence repair failed: ${(error as Error).message}` })
  }
  return logs
}

//----------------------------------------------------------------------------------
//  repair_sequence — public server action: reset a table's sequence to MAX(pk).
//  Recorded in tdba_log.
//----------------------------------------------------------------------------------
export async function repair_sequence({
  targetUrl,
  targetKey,
  table,
  caller = '',
  label  = '',
}: {
  targetUrl: string
  targetKey: string
  table:     string
  caller?:   string
  label?:    string
}): Promise<TableActionResult> {
  const cleanTarget = stripUnsupportedParams(targetUrl)
  const startedAt   = Date.now()
  const log         = await open_dba_group({ group_name: COPY_TAB_GROUP_NAMES.SEQUENCE, target: targetKey, caller })
  const logs = await repair_sequences(cleanTarget, table)
  const hasError = logs.some(l => l.event === 'ERROR')
  const detail   = logs[0]?.detail ?? `${table} — no sequence found`
  const recorded = await recordAction({
    log,
    action:      hasError ? DBA_ACTIONS.SEQUENCE_FAILED : DBA_ACTIONS.SEQUENCE,
    table,
    recs:        null,
    duration_ms: Date.now() - startedAt,
    error:       hasError ? detail : null,
  })
  await write_logging({
    lg_functionname: 'repair_sequence',
    lg_caller:       caller,
    lg_msg:          `[${label || 'target'}] table=${table} — ` + (hasError ? `sequence repair failed: ${detail}` : `sequence repaired: ${detail}`),
    lg_severity:     hasError ? 'E' : 'I',
  })
  return { success: !hasError, message: detail, recorded }
}

//----------------------------------------------------------------------------------
//  vacuum_table — public server action: VACUUM (FULL, ANALYZE) a table to reclaim
//  disk space and refresh planner statistics. Rewrites the table under an exclusive
//  lock — blocks reads/writes for the duration, unlike a plain VACUUM.
//  Recorded in tdba_log.
//----------------------------------------------------------------------------------
export async function vacuum_table({
  targetUrl,
  targetKey,
  table,
  caller = '',
  label  = '',
}: {
  targetUrl: string
  targetKey: string
  table:     string
  caller?:   string
  label?:    string
}): Promise<TableActionResult> {
  const cleanTarget = stripUnsupportedParams(targetUrl)
  const log         = await open_dba_group({ group_name: COPY_TAB_GROUP_NAMES.VACUUM, target: targetKey, caller })
  const done        = await runRecorded({
    log,
    action:       DBA_ACTIONS.VACUUMED,
    failedAction: DBA_ACTIONS.VACUUM_FAILED,
    table,
    run: async () => {
      runSql(cleanTarget, `VACUUM (FULL, ANALYZE) "${table}"`)
      return null
    },
  })
  const { recorded } = done
  if (!done.ok) {
    const message = `${table} — vacuum failed: ${done.error}`
    await write_logging({ lg_functionname: 'vacuum_table', lg_caller: caller, lg_msg: `[${label || 'target'}] table=${table} — ${message}`, lg_severity: 'E' })
    return { success: false, message, recorded }
  }
  const message = `${table} — vacuumed`
  await write_logging({ lg_functionname: 'vacuum_table', lg_caller: caller, lg_msg: `[${label || 'target'}] table=${table} — vacuumed`, lg_severity: 'I' })
  return { success: true, message, recorded }
}

//----------------------------------------------------------------------------------
//  copy_tables — copy selected tables from source to target using pg_dump/psql
//  Repairs sequences after each table. Skips tables with existing rows in target.
//  psql runs with ON_ERROR_STOP=1; its stderr is parsed so load failures are reported.
//  Recorded in tdba_log: one group per call, one row per table (Copied, Skipped or Copy failed),
//  plus a row if a table's sequence could not be reset.
//  Change history:
//    2026-12-12 — psql now runs with ON_ERROR_STOP=1 and stderr is parsed for errors
//    2026-12-24 — recorded in tdba_log; a failed sequence reset or an unreadable target now
//                 counts as an error
//----------------------------------------------------------------------------------
export async function copy_tables({
  sourceUrl,
  targetUrl,
  sourceKey,
  targetKey,
  tables,
  sourceLabel = '',
  targetLabel = '',
  caller = '',
}: {
  sourceUrl: string
  targetUrl: string
  sourceKey: string
  targetKey: string
  tables: string[]
  sourceLabel?: string
  targetLabel?: string
  caller?: string
}): Promise<CopyResult> {
  const allLogs: CopyLog[] = []
  let hasError = false
  let recorded = true
  const group  = await open_dba_group({ group_name: COPY_TAB_GROUP_NAMES.COPY, source: sourceKey, target: targetKey, caller })

  const cleanSource = stripUnsupportedParams(sourceUrl)
  const cleanTarget = stripUnsupportedParams(targetUrl)

  for (const table of tables) {
    const tableLogs: CopyLog[] = []
    const tmpFile = join(tmpdir(), `copy_${table}_${Date.now()}.sql`)
    const startedAt = Date.now()
    //
    //  What the history will say about this table; every way out of the block below sets it
    //
    let action: string            = DBA_ACTIONS.COPY_FAILED
    let copyError: string | null  = 'Stopped unexpectedly'
    let recs: number | null       = null
    let sequenceError             = ''

    try {
      const state = await check_target_state(cleanTarget, [table])
      const targetState = state[table]

      if (targetState.exists && targetState.count > 0) {
        const log: CopyLog = {
          event: 'SKIPPED',
          detail: `${table} — has ${targetState.count.toLocaleString()} rows in target, backup and clear manually first`
        }
        tableLogs.push(log)
        allLogs.push(log)
        action    = DBA_ACTIONS.SKIPPED
        copyError = null
        continue
      }

      const dumpFlags = targetState.exists
        ? `--no-owner --data-only -t ${table}`
        : `--no-owner -t ${table}`

      try {
        execPg(`pg_dump ${dumpFlags} "${cleanSource}" -f "${tmpFile}"`)
      } catch (error) {
        const msg = redact((error as Error).message)
        copyError = msg
        const log: CopyLog = { event: 'ERROR', detail: `${table} — pg_dump failed: ${msg}` }
        tableLogs.push(log)
        allLogs.push(log)
        hasError = true
        continue
      }

      const filtered = readFileSync(tmpFile, 'utf8')
        .split('\n')
        .filter(line => !line.match(/transaction_timeout/))
        .filter(line => !line.match(/setval/))
        .join('\n')
      writeFileSync(tmpFile, filtered, 'utf8')

      //
      //  ON_ERROR_STOP makes psql exit non-zero on the first error, so execPg throws and the
      //  error text (written by psql to stderr, not stdout) is captured and parsed too.
      //  Without it a failed load was only visible in stderr and could be missed.
      //
      let psqlOutput = ''
      let psqlFailed = false
      try {
        psqlOutput = execPg(`psql -v ON_ERROR_STOP=1 "${cleanTarget}" -f "${tmpFile}"`, { encoding: 'utf8' }) as string
      } catch (error) {
        psqlFailed = true
        psqlOutput = redact(`${(error as any).stdout ?? ''}\n${(error as any).stderr ?? ''}`)
      }

      const psqlLogs = parsePsqlOutput(psqlOutput)
      for (const log of psqlLogs) {
        const tagged: CopyLog = { event: log.event, detail: `${table} — ${log.detail}` }
        tableLogs.push(tagged)
        allLogs.push(tagged)
        if (log.event === 'ERROR') hasError = true
      }

      //
      //  psql failed but printed nothing recognisable as an ERROR line — still report it
      //
      const psqlErrorLogged = psqlLogs.some(l => l.event === 'ERROR')
      if (psqlFailed && !psqlErrorLogged) {
        const log: CopyLog = { event: 'ERROR', detail: `${table} — psql failed with no error text` }
        tableLogs.push(log)
        allLogs.push(log)
        hasError = true
      }

      const loadErrors = tableLogs.filter(l => l.event === 'ERROR').map(l => l.detail)
      const copyLog    = psqlLogs.find(l => l.event === 'COPY')
      if (loadErrors.length === 0) {
        action    = DBA_ACTIONS.COPIED
        copyError = null
        recs      = copyLog ? parseInt(copyLog.detail, 10) : null
      } else {
        copyError = loadErrors.join('\n')
      }

      const seqLogs = await repair_sequences(cleanTarget, table)
      for (const log of seqLogs) {
        allLogs.push(log)
        if (log.event === 'ERROR') {
          hasError      = true
          sequenceError = log.detail
        }
      }

    } catch (error) {
      copyError = redact((error as Error).message)
      hasError  = true
      allLogs.push({ event: 'ERROR', detail: `${table} — ${copyError}` })
    } finally {
      if (existsSync(tmpFile)) unlinkSync(tmpFile)
      const saved = await recordAction({ log: group, action, table, recs, duration_ms: Date.now() - startedAt, error: copyError })
      if (!saved) recorded = false
      if (sequenceError) {
        const sequenceSaved = await recordAction({ log: group, action: DBA_ACTIONS.SEQUENCE_FAILED, table, recs: null, duration_ms: 0, error: sequenceError })
        if (!sequenceSaved) recorded = false
      }
    }
  }

  const summary = `${sourceLabel || 'source'} → ${targetLabel || 'target'} — ${tables.length} table(s): ${tables.join(', ')}`
  await write_logging({
    lg_functionname: 'copy_tables',
    lg_caller:       caller,
    lg_msg:          hasError ? `Copy completed with errors: ${summary}` : `Copy completed: ${summary}`,
    lg_severity:     hasError ? 'E' : 'I',
  })

  return { success: !hasError, logs: allLogs, recorded }
}

//----------------------------------------------------------------------------------
//  backup_tables — snapshot target tables in-place before overwriting them
//  Returns conflicts if any backup names already exist; creates nothing in that case.
//  Recorded in tdba_log: one group per call, one row per table; nothing when blocked by a
//  conflict. Throws if the target cannot be read.
//----------------------------------------------------------------------------------
export async function backup_tables({
  targetUrl,
  targetKey,
  tables,
  caller = '',
  label  = '',
}: {
  targetUrl: string
  targetKey: string
  tables: { table: string; backupName: string }[]
  caller?: string
  label?:  string
}): Promise<BackupResult> {
  const cleanTarget = stripUnsupportedParams(targetUrl)
  const backupNames = tables.map(t => t.backupName)

  const namesList = backupNames.map(n => `'${n}'`).join(',')
  const checkOut = runSql(
    cleanTarget,
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN (${namesList})`
  )
  const existing = checkOut.split('\n').map(l => l.trim()).filter(l => l.length > 0 && !l.startsWith('('))

  if (existing.length > 0) {
    await write_logging({
      lg_functionname: 'backup_tables',
      lg_caller:       caller,
      lg_msg:          `[${label || 'target'}] tables=${tables.map(t => t.table).join(', ')} — backup blocked, names already exist: ${existing.join(', ')}`,
      lg_severity:     'E',
    })
    return { conflicts: existing, logs: [], recorded: true }
  }

  const logs: CopyLog[] = []
  let recorded = true
  const group  = await open_dba_group({ group_name: COPY_TAB_GROUP_NAMES.BACKUP, target: targetKey, caller })
  for (const { table, backupName } of tables) {
    const done = await runRecorded({
      log:          group,
      action:       `${DBA_ACTIONS.BACKED_UP} ${backupName}`,
      failedAction: DBA_ACTIONS.BACKUP_FAILED,
      table,
      run: async () => {
        runSql(cleanTarget, `CREATE TABLE "${backupName}" AS SELECT * FROM "${table}"`)
        return null
      },
    })
    if (!done.recorded) recorded = false
    if (!done.ok) {
      logs.push({ event: 'ERROR', detail: `${backupName} — ${done.error}` })
    } else {
      logs.push({ event: 'BACKUP', detail: `${backupName} — created from ${table}` })
    }
  }

  const hasError = logs.some(l => l.event === 'ERROR')
  await write_logging({
    lg_functionname: 'backup_tables',
    lg_caller:       caller,
    lg_msg:          `[${label || 'target'}] tables=${tables.map(t => t.table).join(', ')} — backup ${hasError ? 'completed with errors' : 'completed'}: ${logs.map(l => l.detail).join('; ')}`,
    lg_severity:     hasError ? 'E' : 'I',
  })

  return { conflicts: [], logs, recorded }
}

//----------------------------------------------------------------------------------
//  compare_tables — compare tables between source and target by schema then row count
//  Status mirrors schema sync: identical/different/only_in_source/only_in_target.
//----------------------------------------------------------------------------------
export async function compare_tables({
  sourceUrl,
  targetUrl,
  caller = '',
  sourceLabel = '',
  targetLabel = '',
}: {
  sourceUrl:    string
  targetUrl:    string
  caller?:      string
  sourceLabel?: string
  targetLabel?: string
}): Promise<TableComparisonRow[]> {
  const ddlResult = await compareDDLsFromUrls({
    url1:   sourceUrl,
    url2:   targetUrl,
    label1: sourceLabel,
    label2: targetLabel,
    caller,
  })

  const allTables = ddlResult.rows.map(t => t.table_name)

  const [sourceCounts, targetCounts, sourceSeqs, targetSeqs, sourceMaxIds, targetMaxIds, sourceSizes, targetSizes] = await Promise.all([
    fetchTableCountsFromUrl(sourceUrl, allTables, caller, sourceLabel),
    fetchTableCountsFromUrl(targetUrl, allTables, caller, targetLabel),
    fetchTableSequencesFromUrl(sourceUrl, allTables, caller, sourceLabel),
    fetchTableSequencesFromUrl(targetUrl, allTables, caller, targetLabel),
    fetchTableMaxIdsFromUrl(sourceUrl, allTables, caller, sourceLabel),
    fetchTableMaxIdsFromUrl(targetUrl, allTables, caller, targetLabel),
    fetchTableSizesFromUrl(sourceUrl, allTables, caller, sourceLabel),
    fetchTableSizesFromUrl(targetUrl, allTables, caller, targetLabel),
  ])

  return ddlResult.rows.map(t => ({
    table:         t.table_name,
    status:        t.status,
    sourceCount:   t.status !== 'only_in_target' ? (sourceCounts[t.table_name] ?? null) : null,
    targetCount:   t.status !== 'only_in_source' ? (targetCounts[t.table_name] ?? null) : null,
    sourceNextSeq: t.status !== 'only_in_target' ? (sourceSeqs[t.table_name] ?? null) : null,
    targetNextSeq: t.status !== 'only_in_source' ? (targetSeqs[t.table_name] ?? null) : null,
    sourceMaxId:   t.status !== 'only_in_target' ? (sourceMaxIds[t.table_name] ?? null) : null,
    targetMaxId:   t.status !== 'only_in_source' ? (targetMaxIds[t.table_name] ?? null) : null,
    sourceSize:    t.status !== 'only_in_target' ? (sourceSizes[t.table_name] ?? null) : null,
    targetSize:    t.status !== 'only_in_source' ? (targetSizes[t.table_name] ?? null) : null,
    sourceDDL:     t.sourceDDL,
    targetDDL:     t.targetDDL,
  }))
}

//----------------------------------------------------------------------------------
//  truncate_table — remove all rows from a table in the target database.
//  Recorded in tdba_log.
//----------------------------------------------------------------------------------
export async function truncate_table({
  targetUrl,
  targetKey,
  table,
  caller = '',
  label  = '',
}: {
  targetUrl: string
  targetKey: string
  table:     string
  caller?:   string
  label?:    string
}): Promise<TableActionResult> {
  const cleanTarget = stripUnsupportedParams(targetUrl)
  const log         = await open_dba_group({ group_name: COPY_TAB_GROUP_NAMES.TRUNCATE, target: targetKey, caller })
  const done        = await runRecorded({
    log,
    action:       DBA_ACTIONS.TRUNCATED,
    failedAction: DBA_ACTIONS.TRUNCATE_FAILED,
    table,
    run: async () => {
      runSql(cleanTarget, `TRUNCATE TABLE "${table}" RESTART IDENTITY`)
      return null
    },
  })
  const { recorded } = done
  if (!done.ok) {
    await write_logging({ lg_functionname: 'truncate_table', lg_caller: caller, lg_msg: `[${label || 'target'}] table=${table} — truncate failed: ${done.error}`, lg_severity: 'E' })
    return { success: false, message: done.error, recorded }
  }
  await write_logging({ lg_functionname: 'truncate_table', lg_caller: caller, lg_msg: `[${label || 'target'}] table=${table} — truncated and sequence reset`, lg_severity: 'I' })
  return { success: true, message: `${table} truncated and sequence reset`, recorded }
}

//----------------------------------------------------------------------------------
//  drop_table — permanently delete a table from the target database.
//  Recorded in tdba_log.
//----------------------------------------------------------------------------------
export async function drop_table({
  targetUrl,
  targetKey,
  table,
  caller = '',
  label  = '',
}: {
  targetUrl: string
  targetKey: string
  table:     string
  caller?:   string
  label?:    string
}): Promise<TableActionResult> {
  const cleanTarget = stripUnsupportedParams(targetUrl)
  const log         = await open_dba_group({ group_name: COPY_TAB_GROUP_NAMES.DROP, target: targetKey, caller })
  const done        = await runRecorded({
    log,
    action:       DBA_ACTIONS.DROPPED,
    failedAction: DBA_ACTIONS.DROP_FAILED,
    table,
    run: async () => {
      runSql(cleanTarget, `DROP TABLE "${table}"`)
      return null
    },
  })
  const { recorded } = done
  if (!done.ok) {
    await write_logging({ lg_functionname: 'drop_table', lg_caller: caller, lg_msg: `[${label || 'target'}] table=${table} — drop failed: ${done.error}`, lg_severity: 'E' })
    return { success: false, message: done.error, recorded }
  }
  await write_logging({ lg_functionname: 'drop_table', lg_caller: caller, lg_msg: `[${label || 'target'}] table=${table} — dropped`, lg_severity: 'I' })
  return { success: true, message: `${table} dropped`, recorded }
}
