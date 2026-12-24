//==============================================================================================
//  1) DESCRIPTION
//    runRecorded — does one action to a database, times it, and writes it to tdba_log whether it
//    worked or failed.
//
//    Parameters:
//      log          — the group this action belongs to (from open_dba_group)
//      action       — dba_action when it works
//      failedAction — dba_action when it fails
//      table        — the table changed
//      run          — does the work; returns the rows affected (null if not known), throws if it fails
//
//    Returns:
//      ok       — true when the action worked
//      error    — why it failed, or ''
//      recs     — rows affected, or null
//      recorded — false when the history row could not be saved; the action itself still stands
//
//  2) NOTES
//    Never throws. Passwords in database URLs are removed from error texts before they are
//    returned or saved.
//    Used by the Copy Tables and Backup tabs. Copy to Prod and Duplicate record their own steps
//    (duplicateRun.ts), as they run in the background.
//    Server only: import types from this file in client components, nothing else.
//==============================================================================================

import { write_dba_log } from '@/src/actions/dbaLog'
import type { DbaGroup } from '@/src/actions/dbaLog'
import { redact } from '@/src/lib/duplicateTable'

export type ActionResult = {
  ok:       boolean
  error:    string
  recs:     number | null
  recorded: boolean
}

export async function runRecorded({
  log,
  action,
  failedAction,
  table,
  run,
}: {
  log:          DbaGroup
  action:       string
  failedAction: string
  table:        string
  run:          () => Promise<number | null>
}): Promise<ActionResult> {
  const startedAt = Date.now()
  let recs: number | null = null
  let error = ''
  try {
    recs = await run()
  } catch (caught) {
    error = redact((caught as Error).message) || 'Failed with no error text'
  }
  const ok       = error === ''
  const recorded = await recordAction({
    log,
    action:      ok ? action : failedAction,
    table,
    recs,
    duration_ms: Date.now() - startedAt,
    error:       ok ? null : error,
  })
  const result: ActionResult = { ok, error, recs, recorded }
  return result
}

//----------------------------------------------------------------------------------
//  recordAction — writes one finished action to its group in tdba_log
//  Params:  log — the group; action, table, recs, duration_ms, error — as write_dba_log
//  Returns: true when saved; false when not, or when the group could not be opened
//----------------------------------------------------------------------------------
export async function recordAction({
  log,
  action,
  table,
  recs,
  duration_ms,
  error,
}: {
  log:         DbaGroup
  action:      string
  table:       string
  recs:        number | null
  duration_ms: number
  error:       string | null
}): Promise<boolean> {
  if (log.group === null) return false
  const recorded = await write_dba_log({
    group:      log.group,
    group_name: log.group_name,
    source:     log.source,
    target:     log.target,
    caller:     log.caller,
    action,
    table,
    recs,
    duration_ms,
    error,
  })
  return recorded
}
