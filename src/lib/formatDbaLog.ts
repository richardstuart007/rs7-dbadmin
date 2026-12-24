//==============================================================================================
//  1) DESCRIPTION
//    formatDbaLog — turns one tdba_log row into the texts and colour a table shows.
//
//    Parameters:
//      log — the row
//
//    Returns:
//      the row's dba_ columns as display text, plus:
//      date, time  — when it was recorded, in the browser's time zone
//      failed      — true when the row has an error
//      actionClass — red when it failed
//
//  2) NOTES
//    Shared by DuplicateStepLog (one copy's steps) and HistoryConn (the whole history).
//==============================================================================================

import type { DbaLog } from '@/src/actions/dbaLog'
import { formatCount, formatDuration } from '@/src/lib/format'

export type DbaLogDisplay = {
  dba_dbaid:      number
  dba_group:      number
  dba_group_name: string
  dba_action:     string
  dba_source:     string
  dba_target:     string
  dba_table:      string
  recs:           string
  duration:       string
  dba_error:      string
  date:           string
  time:           string
  failed:         boolean
  actionClass:    string
}

export function formatDbaLog(log: DbaLog): DbaLogDisplay {
  const created = new Date(log.dba_created)
  const failed  = log.dba_error !== null
  const display: DbaLogDisplay = {
    dba_dbaid:      log.dba_dbaid,
    dba_group:      log.dba_group,
    dba_group_name: log.dba_group_name,
    dba_action:     log.dba_action,
    dba_source:     log.dba_source ?? '',
    dba_target:     log.dba_target,
    dba_table:      log.dba_table ?? '',
    recs:           log.dba_recs !== null ? formatCount(log.dba_recs) : '',
    duration:       log.dba_duration_ms > 0 ? formatDuration(log.dba_duration_ms) : '',
    dba_error:      log.dba_error ?? '',
    date:           created.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
    time:           created.toLocaleTimeString('en-GB'),
    failed,
    actionClass:    failed ? 'text-red-700 font-semibold' : '',
  }
  return display
}
