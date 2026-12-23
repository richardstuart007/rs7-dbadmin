//==============================================================================================
//  1) DESCRIPTION
//    startDuplicateRun — starts duplicating one or more tables from one database to another, in
//    the background on the server, and returns straight away. Every finished step is written to
//    tdba_log as one group.
//
//    Parameters:
//      sourceUrl, targetUrl     — connection URLs (never logged)
//      sourceKey, targetKey     — connections.json keys, recorded in tdba_log
//      sourceLabel, targetLabel — connection labels, used in log lines
//      tables                   — the tables, duplicated in this order
//      group_name               — dba_group_name for tdba_log: which button started it
//      caller                   — calling component, for logging
//
//    Returns:
//      started — true when it is now running
//      message — why it was refused, otherwise ''
//
//  2) NOTES
//    One run at a time for the whole of dbadmin, whichever button or browser tab started it.
//    Also refused if source and target are the same, or if "Process started" cannot be saved to
//    tdba_log. If a later tdba_log write fails the run carries on (stopping would leave the
//    target part-copied) and run.warning is set.
//    Stops at the first table that fails, then compares rows and indexes on both sides.
//    The live state is kept on globalThis so a dev code reload does not lose it. Restarting
//    the dev server does interrupt the run; its tdba_log group then has no final row.
//    Server only: import types from this file in client components, nothing else.
//==============================================================================================

import { write_logging } from 'rs7-shared/write_logging'
import { start_dba_group, write_dba_log } from '@/src/actions/dbaLog'
import { fetchTableCountsFromUrl } from '@/src/actions/schemaSyncActions'
import { duplicateTable, fetchMissingIndexes, redact, toDirectUrl } from '@/src/lib/duplicateTable'
import type { DuplicateStep } from '@/src/lib/duplicateTable'
import { DUPLICATE_ACTIONS } from '@/src/lib/constants'

export type DuplicateStatus = 'waiting' | 'copying' | 'done' | 'error'

export type DuplicateRow = {
  table:          string
  status:         DuplicateStatus
  sourceCount:    number | null
  recs:           number | null
  checked:        boolean
  sourceAfter:    number | null
  targetAfter:    number | null
  missingIndexes: string[]
}

export type DuplicateRun = {
  group:       number | null
  group_name:  string
  sourceKey:   string
  targetKey:   string
  running:     boolean
  startedAt:   number
  duration_ms: number
  table:       string | null
  tableNo:     number
  step:        string
  recs:        number | null
  rows:        DuplicateRow[]
  outcome:     string
  error:       string
  warning:     string
}

export type DuplicateRequest = {
  sourceUrl:   string
  targetUrl:   string
  sourceKey:   string
  targetKey:   string
  sourceLabel: string
  targetLabel: string
  tables:      string[]
  group_name:  string
  caller:      string
}

const store = globalThis as typeof globalThis & { duplicateRun?: DuplicateRun }

export async function startDuplicateRun(request: DuplicateRequest): Promise<{ started: boolean; message: string }> {
  const { sourceKey, targetKey, tables, group_name, caller } = request
  if (sourceKey === targetKey) {
    return { started: false, message: 'Source and target are the same database' }
  }
  if (store.duplicateRun?.running) {
    return { started: false, message: `Not started — another copy is already running (${store.duplicateRun.group_name})` }
  }
  //
  //  Take the lock before the first await, so a second request arriving now is refused
  //
  const previousRun = store.duplicateRun
  const rows: DuplicateRow[] = tables.map(table => {
    const row: DuplicateRow = {
      table,
      status:         'waiting',
      sourceCount:    null,
      recs:           null,
      checked:        false,
      sourceAfter:    null,
      targetAfter:    null,
      missingIndexes: [],
    }
    return row
  })
  const run: DuplicateRun = {
    group:       null,
    group_name,
    sourceKey,
    targetKey,
    running:     true,
    startedAt:   Date.now(),
    duration_ms: 0,
    table:       null,
    tableNo:     0,
    step:        'starting',
    recs:        null,
    rows,
    outcome:     '',
    error:       '',
    warning:     '',
  }
  store.duplicateRun = run

  let group: number | null = null
  try {
    group = await start_dba_group({ group_name, action: DUPLICATE_ACTIONS.STARTED, source: sourceKey, target: targetKey, caller })
  } catch {
    group = null
  }
  if (group === null) {
    store.duplicateRun = previousRun
    return { started: false, message: 'Not started — the history table tdba_log could not be written. Nothing was changed.' }
  }
  run.group = group
  //
  //  Deliberately not awaited: the run carries on after this request has been answered
  //
  void runDuplicates(run, request)
  return { started: true, message: '' }
}

//----------------------------------------------------------------------------------
//  getDuplicateRun — the current or last run of one button since the dev server started
//  Params:  group_name — which button
//  Returns: a snapshot with an up-to-date duration, or null if the last run was not its own
//----------------------------------------------------------------------------------
export function getDuplicateRun(group_name: string): DuplicateRun | null {
  const run = store.duplicateRun
  if (!run || run.group_name !== group_name) return null
  const duration_ms = run.running ? Date.now() - run.startedAt : run.duration_ms
  const snapshot: DuplicateRun = { ...run, duration_ms }
  return snapshot
}

//----------------------------------------------------------------------------------
//  runDuplicates — every table in order, stop at the first failure, then compare both sides
//  and write the final row. Always ends with run.running = false.
//  Params: run — the live state, updated in place; request — as startDuplicateRun
//----------------------------------------------------------------------------------
async function runDuplicates(run: DuplicateRun, request: DuplicateRequest): Promise<void> {
  const { sourceUrl, targetUrl, sourceLabel, targetLabel, tables, caller } = request
  const direction = `[${sourceLabel} → ${targetLabel}]`
  let doneCount   = 0
  let failedTable = ''
  try {
    await write_logging({ lg_functionname: 'duplicate_tables', lg_caller: caller, lg_msg: `${direction} start — ${tables.length} table(s): ${tables.join(', ')}`, lg_severity: 'I' })

    //
    //  Count the source rows, for the "rows loaded of total" progress only
    //
    run.step = 'counting source rows'
    const sourceCounts = await fetchTableCountsFromUrl(toDirectUrl(sourceUrl), tables, caller, sourceLabel)
    for (const row of run.rows) row.sourceCount = sourceCounts[row.table] ?? null

    for (const row of run.rows) {
      run.table   = row.table
      run.tableNo = doneCount + 1
      row.status  = 'copying'
      try {
        const result = await duplicateTable({
          sourceUrl,
          targetUrl,
          table:      row.table,
          onProgress: ({ step, recs }) => { run.step = step; run.recs = recs },
          onStep:     step => logStep(run, request, row.table, step),
        })
        row.recs  = result.recs
        run.error = result.error
      } catch (error) {
        run.error = redact((error as Error).message)
      }
      run.recs = null
      if (run.error) {
        row.status  = 'error'
        failedTable = row.table
        break
      }
      row.status = 'done'
      doneCount++
    }

    run.table = null
    const check = await checkTables(run, request)

    const action = failedTable ? `${DUPLICATE_ACTIONS.STOPPED} at ${failedTable}` : DUPLICATE_ACTIONS.COMPLETED
    await logStep(run, request, null, { action, startedAt: run.startedAt, error: failedTable ? run.error : null })

    const countText = `${doneCount} of ${tables.length} table${tables.length === 1 ? '' : 's'} copied`
    const outcome   = failedTable ? `Stopped at ${failedTable} — ${countText}` : `Finished — ${countText}, ${check.text}`
    const severity  = failedTable || !check.ok ? 'E' : 'I'
    run.outcome = outcome
    await write_logging({ lg_functionname: 'duplicate_tables', lg_caller: caller, lg_msg: `${direction} ${outcome}${run.error ? ': ' + run.error : ''}`, lg_severity: severity })
  } catch (error) {
    run.error   = redact((error as Error).message)
    run.outcome = `Stopped unexpectedly — ${doneCount} of ${tables.length} tables copied`
  } finally {
    run.duration_ms = Date.now() - run.startedAt
    run.running     = false
  }
}

//----------------------------------------------------------------------------------
//  checkTables — compares row counts and index names on both sides, fills in the rows and
//  logs the step
//  Params:  run — the live state; request — as startDuplicateRun
//  Returns: ok — true when everything matches; text — the result, e.g. '0 mismatches'
//----------------------------------------------------------------------------------
async function checkTables(run: DuplicateRun, request: DuplicateRequest): Promise<{ ok: boolean; text: string }> {
  const { sourceUrl, targetUrl, sourceLabel, targetLabel, tables, caller } = request
  const startedAt = Date.now()
  run.step = 'checking rows and indexes'
  let missing: Record<string, string[]> = {}
  let checkError = ''
  const [sourceAfter, targetAfter] = await Promise.all([
    fetchTableCountsFromUrl(toDirectUrl(sourceUrl), tables, caller, sourceLabel),
    fetchTableCountsFromUrl(toDirectUrl(targetUrl), tables, caller, targetLabel),
  ])
  try {
    missing = await fetchMissingIndexes(sourceUrl, targetUrl, tables)
  } catch (error) {
    checkError = `Indexes could not be compared: ${redact((error as Error).message)}`
  }
  for (const row of run.rows) {
    row.sourceAfter    = sourceAfter[row.table] ?? null
    row.targetAfter    = targetAfter[row.table] ?? null
    row.missingIndexes = missing[row.table] ?? []
    row.checked        = checkError === ''
  }
  if (checkError) {
    await logStep(run, request, null, { action: DUPLICATE_ACTIONS.CHECK_FAILED, startedAt, error: checkError })
    return { ok: false, text: 'rows and indexes could not be checked' }
  }

  //
  //  A count that could not be read (e.g. the table is missing) is never treated as a match
  //
  const uncounted  = run.rows.filter(r => r.sourceAfter === null || r.targetAfter === null)
  const rowsDiffer = run.rows.filter(r => r.sourceAfter !== null && r.targetAfter !== null && r.sourceAfter !== r.targetAfter)
  const noIndexes  = run.rows.filter(r => r.missingIndexes.length > 0)
  const mismatched = new Set([...uncounted, ...rowsDiffer, ...noIndexes].map(r => r.table))
  const problems   = [
    uncounted.length  > 0 ? `Table missing or not readable: ${uncounted.map(r => r.table).join(', ')}` : '',
    rowsDiffer.length > 0 ? `Row counts differ: ${rowsDiffer.map(r => r.table).join(', ')}` : '',
    noIndexes.length  > 0 ? `Indexes missing on target: ${noIndexes.flatMap(r => r.missingIndexes).join(', ')}` : '',
  ].filter(text => text)
  const text  = `${mismatched.size} mismatch${mismatched.size === 1 ? '' : 'es'}`
  const error = problems.length > 0 ? problems.join('\n') : null
  await logStep(run, request, null, { action: `${DUPLICATE_ACTIONS.CHECKED}: ${text}`, startedAt, error })
  return { ok: mismatched.size === 0, text }
}

//----------------------------------------------------------------------------------
//  logStep — writes one finished step to tdba_log; a failed write only sets run.warning
//  Params: run — the live state; request — as startDuplicateRun; table — the table, or null;
//          step — the finished step
//----------------------------------------------------------------------------------
async function logStep(run: DuplicateRun, request: DuplicateRequest, table: string | null, step: DuplicateStep): Promise<void> {
  let written = false
  try {
    written = await write_dba_log({
      group:       run.group ?? 0,
      group_name:  run.group_name,
      action:      step.action,
      source:      request.sourceKey,
      target:      request.targetKey,
      table,
      recs:        step.recs ?? null,
      duration_ms: Date.now() - step.startedAt,
      error:       step.error ?? null,
      caller:      request.caller,
    })
  } catch {
    written = false
  }
  if (!written) run.warning = 'Some steps could not be saved to tdba_log, so the list below is incomplete.'
}
