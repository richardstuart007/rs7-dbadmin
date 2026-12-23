'use server'

//==============================================================================================
//  1) DESCRIPTION
//    fetch_max_se_date — latest se_date in tse_sessions for the given database, shown by the
//    "Bridge Tracker → Prod" tab after a copy
//
//    Parameters:
//      url           — connection URL
//      caller, label — for write_logging
//
//    Returns:
//      the date as 'YYYY-MM-DD', or null if the table is empty or the read fails
//
//  3) CHANGE HISTORY
//    2026-12-24 — promote_table and promote_log removed: the copy is now a duplicate run
//                 (duplicateActions.ts)
//==============================================================================================

import { write_logging } from 'rs7-shared/write_logging'
import { createArbitraryDb } from '@/src/lib/dbArbitrary'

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
