'use server'

//==============================================================================================
//  1) DESCRIPTION
//    promote_table — replaces one prod table with the local copy for the "Bridge Tracker →
//    Prod" tab: empties the target table (existing truncate_table), then copies every source
//    row into it (existing copy_tables, which also repairs the table's sequence to MAX).
//
//    Parameters:
//      sourceUrl, targetUrl     — connection URLs (from connections.json, never logged)
//      table                    — the table to replace
//      sourceLabel, targetLabel — connection labels, used in log lines
//      caller                   — calling component, for write_logging
//
//    Returns:
//      success    — true when the truncate and copy both completed with no ERROR/SKIPPED log
//      rowsCopied — row count reported by psql's COPY line, or null if none was reported
//      message    — the first error detail on failure, otherwise a short done message
//      logs       — every CopyLog from truncate + copy, for display
//
//  2) NOTES
//    Replacing prod contents in code is agreed only because rs7-bridge-tracker's local
//    database is the full source of truth (see docs/plans/PLAN_bridge-tracker-promote.md).
//    No transaction: if the copy fails after the truncate, that prod table is left empty or
//    partial; the run stops and the user re-runs it.
//    This file also holds fetch_max_se_date and promote_log, used by the same tab.
//==============================================================================================

import { write_logging } from 'rs7-shared/write_logging'
import { createArbitraryDb } from '@/src/lib/dbArbitrary'
import { truncate_table, copy_tables } from '@/src/actions/copyTablesActions'
import type { CopyLog } from '@/src/actions/copyTablesActions'

export type PromoteTableResult = {
  success:    boolean
  rowsCopied: number | null
  message:    string
  logs:       CopyLog[]
}

export async function promote_table({
  sourceUrl,
  targetUrl,
  table,
  sourceLabel = '',
  targetLabel = '',
  caller      = '',
}: {
  sourceUrl:    string
  targetUrl:    string
  table:        string
  sourceLabel?: string
  targetLabel?: string
  caller?:      string
}): Promise<PromoteTableResult> {
  //
  //  1. Empty the prod table
  //
  const truncateResult = await truncate_table({ targetUrl, table, caller, label: targetLabel })
  if (!truncateResult.success) {
    const failed: PromoteTableResult = {
      success:    false,
      rowsCopied: null,
      message:    `${table} — truncate failed: ${truncateResult.message}`,
      logs:       [{ event: 'ERROR', detail: `${table} — truncate failed: ${truncateResult.message}` }],
    }
    return failed
  }

  //
  //  2. Copy every local row (copy_tables also repairs the sequence)
  //
  const copyResult = await copy_tables({
    sourceUrl,
    targetUrl,
    tables: [table],
    sourceLabel,
    targetLabel,
    caller,
  })

  const badLog     = copyResult.logs.find(l => l.event === 'ERROR' || l.event === 'SKIPPED')
  const rowsCopied = parseRowsCopied(copyResult.logs)
  const success    = copyResult.success && !badLog
  const message    = success ? `${table} — ${rowsCopied ?? 0} rows copied` : (badLog?.detail ?? `${table} — copy failed`)

  const result: PromoteTableResult = { success, rowsCopied, message, logs: copyResult.logs }
  return result
}

//----------------------------------------------------------------------------------
//  parseRowsCopied — reads the row count from copy_tables' "<table> — N rows copied" log
//  Params:  logs — CopyLog entries returned by copy_tables
//  Returns: the summed COPY row count, or null if no COPY line was logged
//----------------------------------------------------------------------------------
function parseRowsCopied(logs: CopyLog[]): number | null {
  const copyLogs = logs.filter(l => l.event === 'COPY')
  if (copyLogs.length === 0) return null
  const total = copyLogs.reduce((sum, l) => {
    const match = l.detail.match(/(\d+) rows copied/)
    const rows  = match ? parseInt(match[1], 10) : 0
    return sum + rows
  }, 0)
  return total
}

//----------------------------------------------------------------------------------
//  fetch_max_se_date — latest se_date in tse_sessions for the given database
//  Params:  url — connection URL; caller / label — for write_logging
//  Returns: the date as 'YYYY-MM-DD', or null if the table is empty or the read fails
//----------------------------------------------------------------------------------
export async function fetch_max_se_date({
  url,
  caller = '',
  label  = '',
}: {
  url:     string
  caller?: string
  label?:  string
}): Promise<string | null> {
  if (!url) return null
  const db = createArbitraryDb(url)
  try {
    //
    //  to_char keeps the date as plain text so no timezone shift happens on the way back
    //
    const result  = await db.query({ query: `SELECT to_char(MAX(se_date), 'YYYY-MM-DD') AS se_date FROM public.tse_sessions` })
    const se_date = (result.rows[0]?.se_date as string | null) ?? null
    await write_logging({ lg_functionname: 'fetch_max_se_date', lg_caller: caller, lg_msg: `[${label || 'env'}] table=tse_sessions — max se_date = ${se_date}`, lg_severity: 'I' })
    return se_date
  } catch (error) {
    await write_logging({ lg_functionname: 'fetch_max_se_date', lg_caller: caller, lg_msg: `[${label || 'env'}] table=tse_sessions — failed to fetch max se_date: ` + (error as Error).message, lg_severity: 'E' })
    return null
  }
}

//----------------------------------------------------------------------------------
//  promote_log — writes the run's start / outcome line for the Bridge Tracker → Prod tab
//  Params:  msg — log text; severity — 'I' | 'W' | 'E'; caller — calling component
//  Per-table lines are written by truncate_table / copy_tables themselves.
//----------------------------------------------------------------------------------
export async function promote_log({
  msg,
  severity = 'I',
  caller   = '',
}: {
  msg:       string
  severity?: 'I' | 'W' | 'E'
  caller?:   string
}): Promise<void> {
  await write_logging({ lg_functionname: 'promote_bridge_tracker', lg_caller: caller, lg_msg: msg, lg_severity: severity })
}
