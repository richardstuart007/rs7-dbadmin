'use server'

import { readdirSync, statSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { createArbitraryDb } from '@/src/lib/dbArbitrary'
import { runRecorded } from '@/src/lib/dbaRecord'
import type { ActionResult } from '@/src/lib/dbaRecord'
import type { DbaGroup } from '@/src/actions/dbaLog'
import { DBA_ACTIONS } from '@/src/lib/constants'

//----------------------------------------------------------------------------------
//  list_tables_url — list all public tables with row counts from a database URL
//----------------------------------------------------------------------------------
export async function list_tables_url(url: string): Promise<{ table: string; count: number }[]> {
  if (!url) return []
  const db = createArbitraryDb(url)
  try {
    const tablesRes = await db.query({
      query: `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    })
    const tables: string[] = tablesRes.rows.map((r: { tablename: string }) => r.tablename)
    if (tables.length === 0) return []
    const unions = tables
      .map(t => `SELECT '${t}'::text AS t, COUNT(*)::int AS c FROM public."${t}"`)
      .join(' UNION ALL ')
    const countRes = await db.query({ query: unions })
    const countMap: Record<string, number> = {}
    for (const row of countRes.rows) countMap[row.t] = row.c
    return tables.map(t => ({ table: t, count: countMap[t] ?? 0 }))
  } catch {
    return []
  }
}

//----------------------------------------------------------------------------------
//  check_tables_url — check existence and row count for given table names
//----------------------------------------------------------------------------------
export async function check_tables_url(
  url: string,
  names: string[]
): Promise<{ name: string; exists: boolean; count: number }[]> {
  if (!url || names.length === 0) return names.map(name => ({ name, exists: false, count: 0 }))
  const db = createArbitraryDb(url)
  try {
    const existsRes = await db.query({
      query: `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      params: [names],
    })
    const existingSet = new Set(existsRes.rows.map((r: { tablename: string }) => r.tablename))
    const existing = names.filter(n => existingSet.has(n))
    const countMap: Record<string, number> = {}
    if (existing.length > 0) {
      const unions = existing
        .map(t => `SELECT '${t}'::text AS t, COUNT(*)::int AS c FROM public."${t}"`)
        .join(' UNION ALL ')
      const countRes = await db.query({ query: unions })
      for (const row of countRes.rows) countMap[row.t] = row.c
    }
    return names.map(name => ({
      name,
      exists: existingSet.has(name),
      count: countMap[name] ?? 0,
    }))
  } catch {
    return names.map(name => ({ name, exists: false, count: 0 }))
  }
}

//----------------------------------------------------------------------------------
//  table_duplicate_url — CREATE TABLE backup LIKE base INCLUDING ALL; recorded in tdba_log
//  Params:  url — the database; from — base table; to — backup table; log — history group
//  Returns: the outcome (see runRecorded)
//----------------------------------------------------------------------------------
export async function table_duplicate_url(url: string, from: string, to: string, log: DbaGroup): Promise<ActionResult> {
  const result = await runRecorded({
    log,
    action:       DBA_ACTIONS.DUPLICATED,
    failedAction: DBA_ACTIONS.DUPLICATE_FAILED,
    table:        to,
    run,
  })
  return result

  async function run(): Promise<number | null> {
    const db = createArbitraryDb(url)
    await db.query({ query: `CREATE TABLE public."${to}" (LIKE public."${from}" INCLUDING ALL)` })
    return null
  }
}

//----------------------------------------------------------------------------------
//  table_copy_url — INSERT INTO one table SELECT * FROM another; recorded in tdba_log
//  Params:  url — the database; from, to — tables; log — history group; restoring — true when
//           a backup is copied back to its base table, which the history words differently
//  Returns: the outcome (see runRecorded); recs is the rows copied
//----------------------------------------------------------------------------------
export async function table_copy_url(url: string, from: string, to: string, log: DbaGroup, restoring = false): Promise<ActionResult> {
  const result = await runRecorded({
    log,
    action:       restoring ? DBA_ACTIONS.RESTORED : DBA_ACTIONS.COPIED,
    failedAction: restoring ? DBA_ACTIONS.RESTORE_FAILED : DBA_ACTIONS.COPY_FAILED,
    table:        to,
    run,
  })
  return result

  async function run(): Promise<number | null> {
    const db = createArbitraryDb(url)
    const inserted = await db.query({ query: `INSERT INTO public."${to}" SELECT * FROM public."${from}"` })
    return inserted.rowCount
  }
}

//----------------------------------------------------------------------------------
//  table_truncate_url — TRUNCATE a table; recorded in tdba_log
//  Params:  url — the database; table — the table; log — history group
//  Returns: the outcome (see runRecorded)
//----------------------------------------------------------------------------------
export async function table_truncate_url(url: string, table: string, log: DbaGroup): Promise<ActionResult> {
  const result = await runRecorded({
    log,
    action:       DBA_ACTIONS.TRUNCATED,
    failedAction: DBA_ACTIONS.TRUNCATE_FAILED,
    table:        table,
    run,
  })
  return result

  async function run(): Promise<number | null> {
    const db = createArbitraryDb(url)
    await db.query({ query: `TRUNCATE public."${table}"` })
    return null
  }
}

//----------------------------------------------------------------------------------
//  table_drop_url — DROP TABLE IF EXISTS; recorded in tdba_log
//  Params:  url — the database; table — the table; log — history group
//  Returns: the outcome (see runRecorded)
//----------------------------------------------------------------------------------
export async function table_drop_url(url: string, table: string, log: DbaGroup): Promise<ActionResult> {
  const result = await runRecorded({
    log,
    action:       DBA_ACTIONS.DROPPED,
    failedAction: DBA_ACTIONS.DROP_FAILED,
    table:        table,
    run,
  })
  return result

  async function run(): Promise<number | null> {
    const db = createArbitraryDb(url)
    await db.query({ query: `DROP TABLE IF EXISTS public."${table}"` })
    return null
  }
}

//----------------------------------------------------------------------------------
//  table_seqreset_url — reset all sequences on a table to MAX(pk); recorded in tdba_log
//  Params:  url — the database; table — the table; log — history group
//  Returns: the outcome (see runRecorded)
//----------------------------------------------------------------------------------
export async function table_seqreset_url(url: string, table: string, log: DbaGroup): Promise<ActionResult> {
  const seqSql = `
DO $$
DECLARE
  r RECORD;
  v BIGINT;
BEGIN
  FOR r IN
    SELECT a.attname, pg_get_serial_sequence('public."${table}"', a.attname) AS seq
    FROM pg_class t
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum > 0
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND t.relname = '${table}'
      AND pg_get_serial_sequence('public."${table}"', a.attname) IS NOT NULL
  LOOP
    EXECUTE format('SELECT COALESCE(MAX(%I), 0) FROM public."${table}"', r.attname) INTO v;
    PERFORM setval(r.seq, GREATEST(v, 1), v > 0);
  END LOOP;
END $$`
  const result = await runRecorded({
    log,
    action:       DBA_ACTIONS.SEQUENCE,
    failedAction: DBA_ACTIONS.SEQUENCE_FAILED,
    table:        table,
    run,
  })
  return result

  async function run(): Promise<number | null> {
    const db = createArbitraryDb(url)
    await db.query({ query: seqSql })
    return null
  }
}

//----------------------------------------------------------------------------------
//  table_export_json — export all rows from a table to a JSON file
//----------------------------------------------------------------------------------
export async function table_export_json(
  url: string,
  table: string,
  filePath: string
): Promise<boolean> {
  const db = createArbitraryDb(url)
  try {
    const result = await db.query({ query: `SELECT json_agg(t) FROM public."${table}" t` })
    const rows = result.rows[0]?.json_agg
    if (!rows || !Array.isArray(rows)) return false
    const dir = filePath.substring(0, filePath.lastIndexOf('/') || filePath.lastIndexOf('\\'))
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(filePath, JSON.stringify(rows, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
}

//----------------------------------------------------------------------------------
//  table_import_json — insert rows from a JSON file into a table in batches of 100;
//  recorded in tdba_log. A missing or unreadable file, or a failed insert, is a failure.
//  Params:  url — the database; table — the table; filePath — the JSON file; log — history group
//  Returns: the outcome (see runRecorded); recs is the rows inserted
//----------------------------------------------------------------------------------
export async function table_import_json(
  url: string,
  table: string,
  filePath: string,
  log: DbaGroup
): Promise<ActionResult> {
  const BATCH  = 100
  const result = await runRecorded({
    log,
    action:       DBA_ACTIONS.UPLOADED,
    failedAction: DBA_ACTIONS.UPLOAD_FAILED,
    table,
    run,
  })
  return result

  async function run(): Promise<number | null> {
    if (!existsSync(filePath)) throw new Error(`File not found: ${filePath}`)
    const db = createArbitraryDb(url)
    const jsonData: Record<string, unknown>[] = JSON.parse(readFileSync(filePath, 'utf-8'))
    if (!Array.isArray(jsonData)) throw new Error(`Not a list of rows: ${filePath}`)
    let total = 0
    for (let i = 0; i < jsonData.length; i += BATCH) {
      const batch = jsonData.slice(i, i + BATCH)
      const cols = Object.keys(batch[0])
      const placeholders = batch
        .map((_, ri) => `(${cols.map((_, ci) => `$${ri * cols.length + ci + 1}`).join(', ')})`)
        .join(', ')
      const values = batch.flatMap(row => cols.map(c => row[c]))
      const result = await db.query({
        query: `INSERT INTO public."${table}" (${cols.map(c => `"${c}"`).join(', ')}) VALUES ${placeholders}`,
        params: values,
      })
      total += result.rowCount ?? 0
    }
    return total
  }
}

//----------------------------------------------------------------------------------
//  directory_list_local — list file names in a local directory (no DB needed)
//----------------------------------------------------------------------------------
export async function directory_list_local(dirPath: string): Promise<string[]> {
  try {
    if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return []
    return readdirSync(dirPath).filter(f => statSync(join(dirPath, f)).isFile())
  } catch {
    return []
  }
}

//----------------------------------------------------------------------------------
//  file_count_json_local — count rows in a JSON array file (no DB needed)
//----------------------------------------------------------------------------------
export async function file_count_json_local(filePath: string): Promise<number> {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return 0
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8'))
    return Array.isArray(parsed) ? parsed.length : 0
  } catch {
    return 0
  }
}
