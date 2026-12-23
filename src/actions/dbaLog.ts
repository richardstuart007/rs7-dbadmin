'use server'

//==============================================================================================
//  1) DESCRIPTION
//    write_dba_log — writes one tdba_log row: one thing dbadmin has done, to which database.
//
//    Parameters:
//      group       — the group this action belongs to (see start_dba_group)
//      group_name  — what the group was, e.g. 'Bridge Tracker → Prod'
//      action      — what was done, e.g. 'Truncated on prod'
//      source      — connection key read from (never a URL), if any
//      target      — connection key changed (never a URL)
//      table       — table acted on, if any
//      recs        — rows affected, where known
//      duration_ms — how long the action took
//      error       — error text; omit when the action worked
//      caller      — calling component, for logging
//
//    Returns:
//      true when the row was saved, false when it was not
//
//  2) NOTES
//    tdba_log is in dbadmin's own database (POSTGRES_URL), not in the databases it changes, so
//    one table covers every project and a copy cannot overwrite its own history.
//    One click of a button that changes a database is one group. This file also holds
//    start_dba_group, fetch_dba_logs and fetch_latest_dba_group. Any tab may use them.
//==============================================================================================

import { table_fetch } from 'rs7-shared/table_fetch'
import { table_write } from 'rs7-shared/table_write'

const TABLE = 'tdba_log'

export type DbaLog = {
  dba_dbaid:       number
  dba_group:       number
  dba_group_name:  string
  dba_action:      string
  dba_source:      string | null
  dba_target:      string
  dba_table:       string | null
  dba_recs:        number | null
  dba_duration_ms: number
  dba_error:       string | null
  dba_created:     Date | string
}

export async function write_dba_log({
  group,
  group_name,
  action,
  source      = null,
  target,
  table       = null,
  recs        = null,
  duration_ms = 0,
  error       = null,
  caller      = '',
}: {
  group:        number
  group_name:   string
  action:       string
  source?:      string | null
  target:       string
  table?:       string | null
  recs?:        number | null
  duration_ms?: number
  error?:       string | null
  caller?:      string
}): Promise<boolean> {
  const result = await table_write({
    caller,
    table: TABLE,
    columnValuePairs: [
      { column: 'dba_group',       value: group },
      { column: 'dba_group_name',  value: group_name },
      { column: 'dba_action',      value: action },
      { column: 'dba_source',      value: source },
      { column: 'dba_target',      value: target },
      { column: 'dba_table',       value: table },
      { column: 'dba_recs',        value: recs },
      { column: 'dba_duration_ms', value: duration_ms },
      { column: 'dba_error',       value: error },
    ],
  })
  return result.ok
}

//----------------------------------------------------------------------------------
//  start_dba_group — allocates the next group number (highest so far + 1) and writes
//  the group's first row
//  Params:  group_name, action, source, target, caller — as write_dba_log
//  Returns: the group number, or null if the history could not be read or written
//----------------------------------------------------------------------------------
export async function start_dba_group({
  group_name,
  action,
  source = null,
  target,
  caller = '',
}: {
  group_name: string
  action:     string
  source?:    string | null
  target:     string
  caller?:    string
}): Promise<number | null> {
  const highest = await table_fetch({
    caller,
    table:     TABLE,
    columns:   ['dba_group'],
    orderBy:   'dba_group DESC',
    limit:     1,
    skipCache: true,
  })
  if (!highest.ok) return null
  const group   = ((highest.data[0]?.dba_group as number | undefined) ?? 0) + 1
  const written = await write_dba_log({ group, group_name, action, source, target, caller })
  const result  = written ? group : null
  return result
}

//----------------------------------------------------------------------------------
//  fetch_dba_logs — every row of one group, oldest first
//  Params:  group — the group number; caller — for logging
//  Returns: the rows, or null if the history could not be read
//----------------------------------------------------------------------------------
export async function fetch_dba_logs({ group, caller = '' }: { group: number; caller?: string }): Promise<DbaLog[] | null> {
  const result = await table_fetch({
    caller,
    table:                 TABLE,
    whereColumnValuePairs: [{ column: 'dba_group', value: group }],
    orderBy:               'dba_dbaid',
    skipCache:             true,
    noLog:                 true,
  })
  const logs = result.ok ? (result.data as DbaLog[]) : null
  return logs
}

//----------------------------------------------------------------------------------
//  fetch_latest_dba_group — the most recent group number for a group name
//  Params:  group_name — the name to look for; caller — for logging
//  Returns: ok — false if the history could not be read; group — the number, or null if none
//----------------------------------------------------------------------------------
export async function fetch_latest_dba_group({ group_name, caller = '' }: { group_name: string; caller?: string }): Promise<{ ok: boolean; group: number | null }> {
  const latest = await table_fetch({
    caller,
    table:                 TABLE,
    columns:               ['dba_group'],
    whereColumnValuePairs: [{ column: 'dba_group_name', value: group_name }],
    orderBy:               'dba_dbaid DESC',
    limit:                 1,
    skipCache:             true,
    noLog:                 true,
  })
  const group  = (latest.data[0]?.dba_group as number | undefined) ?? null
  const result = { ok: latest.ok, group }
  return result
}
