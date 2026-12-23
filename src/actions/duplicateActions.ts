'use server'

//==============================================================================================
//  1) DESCRIPTION
//    start_duplicate — starts duplicating tables from one database to another on the server and
//    returns straight away. The page follows it with fetch_duplicate_state.
//
//    Parameters:
//      request — source, target, tables and group name; see startDuplicateRun
//
//    Returns:
//      started — true when it is now running
//      message — why it was refused, otherwise ''
//
//  2) NOTES
//    The work is in src/lib/duplicateRun.ts and src/lib/duplicateTable.ts. Used by the Bridge
//    Tracker → Prod tab and the Duplicate button on the Copy Tables tab, through the
//    useDuplicateRun hook.
//==============================================================================================

import { startDuplicateRun, getDuplicateRun } from '@/src/lib/duplicateRun'
import type { DuplicateRequest, DuplicateRun } from '@/src/lib/duplicateRun'
import { fetch_dba_logs, fetch_latest_dba_group } from '@/src/actions/dbaLog'
import type { DbaLog } from '@/src/actions/dbaLog'

export type DuplicateState = {
  run:    DuplicateRun | null
  logs:   DbaLog[]
  logsOk: boolean
}

export async function start_duplicate(request: DuplicateRequest): Promise<{ started: boolean; message: string }> {
  const result = await startDuplicateRun(request)
  return result
}

//----------------------------------------------------------------------------------
//  fetch_duplicate_state — one button's live run, plus that run's steps from tdba_log. With
//  no run in memory, the steps are those of its latest one recorded.
//  Params:  group_name — which button; caller — for logging
//  Returns: run — the live state, or null; logs — the steps; logsOk — false if tdba_log
//           could not be read
//----------------------------------------------------------------------------------
export async function fetch_duplicate_state({ group_name, caller = '' }: { group_name: string; caller?: string }): Promise<DuplicateState> {
  //
  //  The run is read before the logs: a run seen as finished has already written its last step
  //
  const run    = getDuplicateRun(group_name)
  const latest = run ? { ok: true, group: run.group } : await fetch_latest_dba_group({ group_name, caller })
  const logs   = latest.group !== null ? await fetch_dba_logs({ group: latest.group, caller }) : []
  const state: DuplicateState = { run, logs: logs ?? [], logsOk: latest.ok && logs !== null }
  return state
}
