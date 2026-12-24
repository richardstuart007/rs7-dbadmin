'use client'

import { useState } from 'react'
import { MyButton } from 'rs7-shared/MyButton'
import { MyInput } from 'rs7-shared/MyInput'
import { MyConfirmDialog } from 'rs7-shared/MyConfirmDialog'
import type { ConfirmDialogInt } from 'rs7-shared/MyConfirmDialog'
import { MyHelp } from 'rs7-shared/MyHelp'
import type { HelpItem } from 'rs7-shared/MyHelp'
import {
  list_tables_url,
  check_tables_url,
  table_duplicate_url,
  table_copy_url,
  table_truncate_url,
  table_drop_url,
  table_seqreset_url,
  table_export_json,
  table_import_json,
  directory_list_local,
  file_count_json_local,
} from '@/src/actions/backupActions'
import { open_dba_group } from '@/src/actions/dbaLog'
import type { DbaGroup } from '@/src/actions/dbaLog'
import type { ActionResult } from '@/src/lib/dbaRecord'
import { BACKUP_TAB_GROUP_NAMES, HISTORY_NOT_SAVED_TEXT } from '@/src/lib/constants'
import ConnectionPicker from './ConnectionPicker'
import type { ConnectionEntry } from '@/src/types/connections'

const DIR_PREFIX = 'C:/backups/'
const BACKUP_CHAR = 'z'

const HELP_ITEMS: HelpItem[] = [
  { heading: 'Backup tab', body: 'Manage in-database backup copies of your tables. Each backup is a full copy of the base table stored in the same database under a z{prefix}_{table} name. Use the PC Folder section to also download/upload table data as JSON files.' },
  { heading: 'Backup prefix', body: 'A short label (e.g. "1", "pre-release") used to name backup tables: z{prefix}_{table}. Change the prefix and click Refresh to load a different set of backups.' },
  { heading: 'SeqReset', body: 'Resets the auto-increment sequence on the base table to MAX(id). Run this after copying data in to avoid primary key conflicts on future inserts.' },
  { heading: 'Duplicate', body: 'Creates a new empty backup table with the same structure (columns, types, constraints) as the base table. Only available when no backup exists for this prefix.' },
  { heading: 'Clear', body: 'Deletes all rows from the backup table but keeps the table structure. Use before Copy if the backup already has data.' },
  { heading: 'Copy', body: 'Copies all rows from the base table into the backup table. Automatically clears the backup first if it already has rows.' },
  { heading: 'ToBase', body: 'Restores the base table from the backup: truncates the base table, copies all backup rows in, then resets the sequence.' },
  { heading: 'Drop', body: 'Permanently drops the backup table. The base table is not affected.' },
  { heading: 'PC Folder', body: 'Subfolder under C:/backups/ for JSON file operations. Type a name and click Refresh to scan it. Use Down to export a base table to JSON and Upload to import a JSON file into a backup table.' },
  { heading: 'Down', body: 'Exports all rows from the base table to a JSON file in the PC Folder. File is named {table}.json.' },
  { heading: 'Upload', body: 'Imports rows from a JSON file in the PC Folder into the backup table. Clears the backup first if it has rows, then resets the sequence.' },
  { heading: 'History', body: 'Every button that changes the database is recorded, whether it works or fails; an ALL button is one group. See the History tab. Down only writes a file, so it is not recorded.' },
]

type BaseRow    = { table: string; count: number }
type BackupRow  = { name: string; exists: boolean; count: number }
type JsonRow    = { exists: boolean; count: number }
type Routine    = keyof typeof BACKUP_TAB_GROUP_NAMES | 'DOWN'

//
//  What one routine did to one table: why it failed ('' if it did not), rows copied or uploaded,
//  whether every step was saved in the history, and how many steps worked
//
type Outcome = { error: string; recs: number | null; recorded: boolean; stepsDone: number }

const ROUTINE_LABELS: Record<Routine, string> = {
  SEQRESET: 'SeqReset',
  DUP:      'Duplicate',
  CLEAR:    'Clear',
  COPY:     'Copy',
  TOBASE:   'ToBase',
  DROP:     'Drop',
  DOWN:     'Down',
  UPLOAD:   'Upload',
}

//----------------------------------------------------------------------------------------------
//  BackupConn — URL-based backup management, mirroring rs7-shared's table.tsx Backup tab
//  All pg operations use createArbitraryDb via server actions in backupActions.ts
//----------------------------------------------------------------------------------------------
export default function BackupConn({ connections }: { connections: ConnectionEntry[] }) {
  const firstKey = connections[0]?.key ?? ''

  const [connKey, setConnKey]             = useState(firstKey)
  const [tables, setTables]               = useState<BaseRow[]>([])
  const [backupPrefix, setBackupPrefix]   = useState('1')
  const [backups, setBackups]             = useState<BackupRow[]>([])
  const [dataDirectory, setDataDirectory] = useState('')
  const [jsonRows, setJsonRows]           = useState<JsonRow[]>([])
  const [message, setMessage]             = useState('')
  const [running, setRunning]             = useState(false)
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogInt>({
    isOpen: false, title: '', subTitle: '', onConfirm: () => {},
  })

  const conn = connections.find(c => c.key === connKey)
  const url  = conn?.url ?? ''

  function backupName(table: string) { return `${BACKUP_CHAR}${backupPrefix}_${table}` }

  //----------------------------------------------------------------------------------------------
  //  refreshBase — reload base tables with row counts
  //----------------------------------------------------------------------------------------------
  async function refreshBase() {
    if (!url) return
    setMessage('Loading tables...')
    setRunning(true)
    try {
      const rows = await list_tables_url(url)
      setTables(rows)
      setBackups([])
      setJsonRows([])
      setMessage(`${rows.length} tables`)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  refreshBackups — reload backup table existence + counts
  //----------------------------------------------------------------------------------------------
  async function refreshBackups() {
    if (!url || tables.length === 0) return
    setMessage('Loading backups...')
    setRunning(true)
    try {
      const names  = tables.map(t => backupName(t.table))
      const result = await check_tables_url(url, names)
      setBackups(result)
      setMessage('Backups refreshed')
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  refreshDirectory — scan PC folder for JSON files
  //----------------------------------------------------------------------------------------------
  async function refreshDirectory() {
    if (!dataDirectory || tables.length === 0) return
    setMessage('Scanning folder...')
    setRunning(true)
    try {
      const dirPath = `${DIR_PREFIX}${dataDirectory}`
      const files   = await directory_list_local(dirPath)
      const stripped = new Set(files.map(f => f.replace(/\.json$/, '')))
      const rows: JsonRow[] = await Promise.all(
        tables.map(async t => {
          if (!stripped.has(t.table)) return { exists: false, count: 0 }
          const count = await file_count_json_local(`${dirPath}/${t.table}.json`)
          return { exists: true, count }
        })
      )
      setJsonRows(rows)
      setMessage('Folder scanned')
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  confirm — show confirm dialog before destructive operations
  //----------------------------------------------------------------------------------------------
  function confirm(title: string, subTitle: string, onConfirm: () => void) {
    setConfirmDialog({ isOpen: true, title, subTitle, onConfirm })
  }

  //----------------------------------------------------------------------------------------------
  //  performSingle — a row's button: runs the routine for one table and shows the result
  //  Params: routine — which button; index — the table's row
  //----------------------------------------------------------------------------------------------
  async function performSingle(routine: Routine, index: number) {
    const { table } = tables[index]
    const label     = ROUTINE_LABELS[routine]
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    setMessage(`${label} ${table}...`)
    try {
      const log     = await openGroup(routine)
      const outcome = await performOne(routine, index, log)
      const rows    = outcome?.recs != null ? ` — ${outcome.recs} rows` : ''
      const text    = outcome === null
        ? `${label} ${table} — nothing to do`
        : outcome.error ? `${label} ${table} failed: ${outcome.error}` : `${label} ${table} done${rows}`
      const recorded = outcome?.recorded ?? true
      setMessage(recorded ? text : `${text}${HISTORY_NOT_SAVED_TEXT}`)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  performAll — an ALL button: runs the routine for every table, as one history group
  //  Params: routine — which button
  //----------------------------------------------------------------------------------------------
  async function performAll(routine: Routine) {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    setMessage(`Running ${routine} for all tables...`)
    setRunning(true)
    try {
      const log      = await openGroup(routine)
      const results  = await Promise.all(tables.map((_, i) => performOne(routine, i, log)))
      const outcomes = results.filter(outcome => outcome !== null)
      const errors   = tables.flatMap((t, i) => (results[i]?.error ? [`${t.table}: ${results[i].error}`] : []))
      const recorded = outcomes.every(outcome => outcome.recorded)
      await Promise.all([refreshBase(), refreshBackups()])
      if (routine === 'DOWN' && dataDirectory) await refreshDirectory()
      const text = errors.length === 0
        ? `${routine} ALL done`
        : `${routine} ALL: ${errors.length} of ${outcomes.length} failed — ${errors.join('; ')}`
      setMessage(recorded ? text : `${text}${HISTORY_NOT_SAVED_TEXT}`)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  openGroup — the history group for one click; Down has none, as it changes no database
  //  Params:  routine — which button
  //  Returns: the group, or null for Down
  //----------------------------------------------------------------------------------------------
  async function openGroup(routine: Routine): Promise<DbaGroup | null> {
    if (routine === 'DOWN') return null
    const log = await open_dba_group({ group_name: BACKUP_TAB_GROUP_NAMES[routine], target: connKey, caller: 'BackupConn' })
    return log
  }

  //----------------------------------------------------------------------------------------------
  //  performOne — runs one routine for one table
  //  Params:  routine — which button; index — the table's row; log — the click's history group
  //  Returns: the outcome, or null when there was nothing to do for this table
  //----------------------------------------------------------------------------------------------
  async function performOne(routine: Routine, index: number, log: DbaGroup | null): Promise<Outcome | null> {
    if (routine === 'DOWN') return performDown(index)
    if (log === null) return null
    switch (routine) {
      case 'SEQRESET': return performSeqReset(index, log)
      case 'DUP':      return performDup(index, log)
      case 'CLEAR':    return performClear(index, log)
      case 'COPY':     return performCopy(index, log)
      case 'TOBASE':   return performToBase(index, log)
      case 'DROP':     return performDrop(index, log)
      case 'UPLOAD':   return performUpload(index, log)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  Each routine for one table
  //  Params:  index — the table's row; log — the click's history group
  //  Returns: the outcome, or null when there was nothing to do
  //----------------------------------------------------------------------------------------------
  async function performSeqReset(index: number, log: DbaGroup): Promise<Outcome | null> {
    const outcome = await runSteps([() => table_seqreset_url(url, tables[index].table, log)])
    return outcome
  }

  async function performDup(index: number, log: DbaGroup): Promise<Outcome | null> {
    const { table } = tables[index]
    if (backups[index]?.exists) return null
    const outcome = await runSteps([() => table_duplicate_url(url, table, backupName(table), log)])
    if (!outcome.error) updateBackup(index, { name: backupName(table), exists: true, count: 0 })
    return outcome
  }

  async function performClear(index: number, log: DbaGroup): Promise<Outcome | null> {
    const bk = backups[index]
    if (!bk?.exists || bk.count === 0) return null
    const outcome = await runSteps([() => table_truncate_url(url, bk.name, log)])
    if (!outcome.error) updateBackup(index, { ...bk, count: 0 })
    return outcome
  }

  async function performCopy(index: number, log: DbaGroup): Promise<Outcome | null> {
    const t  = tables[index]
    const bk = backups[index]
    if (!bk?.exists || t.count === 0) return null
    const steps = [() => table_copy_url(url, t.table, bk.name, log)]
    if (bk.count > 0) steps.unshift(() => table_truncate_url(url, bk.name, log))
    const outcome = await runSteps(steps)
    if (!outcome.error) updateBackup(index, { ...bk, count: outcome.recs ?? t.count })
    else if (outcome.stepsDone > 0) updateBackup(index, { ...bk, count: 0 })
    return outcome
  }

  async function performToBase(index: number, log: DbaGroup): Promise<Outcome | null> {
    const t  = tables[index]
    const bk = backups[index]
    if (!bk?.exists || bk.count === 0) return null
    const outcome = await runSteps([
      () => table_truncate_url(url, t.table, log),
      () => table_copy_url(url, bk.name, t.table, log, true),
      () => table_seqreset_url(url, t.table, log),
    ])
    //
    //  Truncated but not restored: the base table is now empty, and the page must show that
    //
    const restored = outcome.stepsDone >= 2
    const count    = restored ? (outcome.recs ?? bk.count) : 0
    if (outcome.stepsDone > 0) setTables(prev => { const n=[...prev]; n[index]={...n[index],count}; return n })
    return outcome
  }

  async function performDrop(index: number, log: DbaGroup): Promise<Outcome | null> {
    const bk = backups[index]
    if (!bk?.exists) return null
    const outcome = await runSteps([() => table_drop_url(url, bk.name, log)])
    if (!outcome.error) updateBackup(index, { ...bk, exists: false, count: 0 })
    return outcome
  }

  async function performDown(index: number): Promise<Outcome | null> {
    const t = tables[index]
    if (t.count === 0) return null
    const ok = await table_export_json(url, t.table, `${DIR_PREFIX}${dataDirectory}/${t.table}.json`)
    if (ok) setJsonRows(prev => { const n=[...prev]; n[index]={exists:true,count:t.count}; return n })
    const outcome: Outcome = { error: ok ? '' : 'export failed', recs: null, recorded: true, stepsDone: 1 }
    return outcome
  }

  async function performUpload(index: number, log: DbaGroup): Promise<Outcome | null> {
    const { table } = tables[index]
    const bk        = backups[index]
    if (!bk?.exists || !jsonRows[index]?.exists) return null
    const steps = [
      () => table_import_json(url, bk.name, `${DIR_PREFIX}${dataDirectory}/${table}.json`, log),
      () => table_seqreset_url(url, bk.name, log),
    ]
    if (bk.count > 0) steps.unshift(() => table_truncate_url(url, bk.name, log))
    const outcome = await runSteps(steps)
    if (outcome.recs !== null) updateBackup(index, { ...bk, count: outcome.recs })
    else if (outcome.stepsDone > 0) updateBackup(index, { ...bk, count: 0 })
    return outcome
  }

  //----------------------------------------------------------------------------------------------
  //  updateBackup — replaces one row of the backup side of the table
  //  Params: index — the row; backup — its new values
  //----------------------------------------------------------------------------------------------
  function updateBackup(index: number, backup: BackupRow) {
    setBackups(prev => { const n=[...prev]; n[index]=backup; return n })
  }

  function confirmAll(routine: Routine, title: string, subTitle: string) {
    confirm(title, subTitle, () => performAll(routine))
  }

  const anyBackupExists = backups.some(b => b?.exists)
  const noBackupExists  = backups.length > 0 && !anyBackupExists

  return (
    <div>
      <div className='flex items-center gap-2 mb-3'>
        <MyHelp items={HELP_ITEMS} title='Backup Help' label='Help' />
      </div>

      <div className='mb-3'>
        <ConnectionPicker
          label='Database'
          connections={connections}
          value={connKey}
          onChange={v => { setConnKey(v); setTables([]); setBackups([]); setJsonRows([]); setMessage('') }}
        />
      </div>

      {tables.length === 0 ? (
        <div className='ml-20'>
          <MyButton onClick={refreshBase} overrideClass='h-6 px-2 py-2' disabled={!url || running}>
            Load Tables
          </MyButton>
        </div>
      ) : (
        <div className='overflow-x-auto'>
          <table className='min-w-full text-gray-900 table-auto text-xs'>
            <thead className='sticky top-0 z-10 bg-gray-50 text-left font-normal'>
              {/* Header row 1 — section labels */}
              <tr>
                <th className='pb-1 px-2' colSpan={3}>
                  <div className='font-bold rounded border border-blue-500 py-1 text-center'>Postgres Base Tables</div>
                </th>
                <th className='pb-1 px-2' colSpan={8}>
                  <div className='font-bold rounded border border-blue-500 py-1 text-center'>Postgres Backup Tables</div>
                </th>
                <th className='pb-1 px-2' colSpan={4}>
                  <div className='font-bold rounded border border-blue-500 py-1 text-center'>{`PC Folder (${DIR_PREFIX}${dataDirectory})`}</div>
                </th>
              </tr>
              {/* Header row 2 — column names */}
              <tr>
                <th className='px-2'>Table</th>
                <th className='px-2 text-right'>Records</th>
                <th className='px-2 text-center'>Reset</th>
                <th className='px-2'>Backup table</th>
                <th className='px-2 text-center'>Exists</th>
                <th className='px-2 text-right'>Records</th>
                <th className='px-2 text-center'>Drop</th>
                <th className='px-2 text-center'>Duplicate</th>
                <th className='px-2 text-center'>Clear</th>
                <th className='px-2 text-center'>Copy</th>
                <th className='px-2 text-center'>ToBase</th>
                <th className='px-2 text-center'>
                  <div className='inline-flex items-center gap-1'>
                    <MyInput
                      overrideClass='w-32 text-center'
                      type='text'
                      value={dataDirectory}
                      onChange={e => setDataDirectory(e.target.value)}
                    />
                  </div>
                </th>
                <th className='px-2 text-center'>Exists</th>
                <th className='px-2 text-right'>Records</th>
                <th className='px-2 text-center'>Upload</th>
              </tr>
              {/* Header row 3 — ALL-row buttons */}
              <tr className='align-bottom'>
                <th className='px-2'></th>
                <th className='px-2 text-right'>
                  <MyButton onClick={refreshBase} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Refresh</MyButton>
                </th>
                <th className='px-2 text-center'>
                  <MyButton onClick={() => confirmAll('SEQRESET','RESET SEQUENCE for ALL','Reset Sequence on BASE')} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>SeqReset</MyButton>
                </th>
                <th className='px-2 text-left'>
                  <div className='inline-flex items-center gap-1'>
                    <MyInput overrideClass='w-20' type='text' value={backupPrefix} onChange={e => setBackupPrefix(e.target.value)} />
                  </div>
                </th>
                <th className='px-2 text-center'>
                  <MyButton onClick={refreshBackups} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Refresh</MyButton>
                </th>
                <th className='px-2'></th>
                <th className='px-2 text-center'>
                  {anyBackupExists && <MyButton onClick={() => confirmAll('DROP','DROP for ALL','Drop BACKUP')} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Drop ALL</MyButton>}
                </th>
                <th className='px-2 text-center'>
                  {noBackupExists && <MyButton onClick={() => confirmAll('DUP','DUPLICATE for ALL','Duplicate from BASE to BACKUP')} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Dup ALL</MyButton>}
                </th>
                <th className='px-2 text-center'>
                  {anyBackupExists && <MyButton onClick={() => confirmAll('CLEAR','CLEAR for ALL','Clear BACKUP')} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Clear ALL</MyButton>}
                </th>
                <th className='px-2 text-center'>
                  {anyBackupExists && <MyButton onClick={() => confirmAll('COPY','COPY for ALL','Copy from BASE to BACKUP')} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Copy ALL</MyButton>}
                </th>
                <th className='px-2 text-center'>
                  {tables.length > 0 && <MyButton onClick={() => confirmAll('TOBASE','COPY for ALL to ToBase','Copy from BACKUP to BASE')} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>ToBase ALL</MyButton>}
                </th>
                <th className='px-2 text-center'>
                  {tables.length > 0 && dataDirectory && <MyButton onClick={() => confirmAll('DOWN','DOWN for ALL',`Down from BASE to ${DIR_PREFIX}${dataDirectory}`)} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Down ALL</MyButton>}
                </th>
                <th className='px-2 text-center'>
                  {dataDirectory && <MyButton onClick={refreshDirectory} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Refresh</MyButton>}
                </th>
                <th className='px-2'></th>
                <th className='px-2 text-center'>
                  {jsonRows.some(j => j?.exists) && <MyButton onClick={() => confirmAll('UPLOAD','UPLOAD for ALL',`Upload from ${DIR_PREFIX}${dataDirectory} to BACKUP`)} overrideClass='h-6 px-2 py-1 bg-red-500 hover:bg-red-600' disabled={running}>Upload ALL</MyButton>}
                </th>
              </tr>
            </thead>
            <tbody>
              {tables.map((row, i) => {
                const bk = backups[i]
                const jr = jsonRows[i]
                return (
                  <tr key={row.table} className={i % 2 === 0 ? 'bg-white' : 'bg-blue-50'}>
                    <td className='px-2 py-1'>{row.table}</td>
                    <td className='px-2 py-1 text-right'>{row.count}</td>
                    <td className='px-2 py-1 text-center'>
                      <MyButton onClick={() => confirm('SEQRESET','Reset Sequence on BASE', () => performSingle('SEQRESET', i))} overrideClass='h-6 px-2 py-1'>SeqReset</MyButton>
                    </td>
                    <td className='px-2 py-1'>{bk?.name ?? backupName(row.table)}</td>
                    <td className='px-2 py-1 text-center'>{bk?.exists ? 'Y' : ''}</td>
                    <td className='px-2 py-1 text-right'>{bk?.exists ? bk.count : ''}</td>
                    <td className='px-2 py-1 text-center'>
                      {bk?.exists && <MyButton onClick={() => confirm('DROP','Drop BACKUP', () => performSingle('DROP', i))} overrideClass='h-6 px-2 py-1'>Drop</MyButton>}
                    </td>
                    <td className='px-2 py-1 text-center'>
                      {!bk?.exists && <MyButton onClick={() => confirm('DUPLICATE','Duplicate BASE to BACKUP', () => performSingle('DUP', i))} overrideClass='h-6 px-2 py-1'>Duplicate</MyButton>}
                    </td>
                    <td className='px-2 py-1 text-center'>
                      {bk?.exists && <MyButton onClick={() => confirm('CLEAR','Clear BACKUP', () => performSingle('CLEAR', i))} overrideClass='h-6 px-2 py-1'>Clear</MyButton>}
                    </td>
                    <td className='px-2 py-1 text-center'>
                      {bk?.exists && <MyButton onClick={() => confirm('COPY','Copy BASE to BACKUP', () => performSingle('COPY', i))} overrideClass='h-6 px-2 py-1'>Copy</MyButton>}
                    </td>
                    <td className='px-2 py-1 text-center'>
                      {bk?.exists && (bk.count ?? 0) > 0 && <MyButton onClick={() => confirm('TOBASE','Restore BACKUP to BASE', () => performSingle('TOBASE', i))} overrideClass='h-6 px-2 py-1'>ToBase</MyButton>}
                    </td>
                    <td className='px-2 py-1 text-center'>
                      {row.count > 0 && dataDirectory && <MyButton onClick={() => confirm('DOWN','Export BASE to JSON', () => performSingle('DOWN', i))} overrideClass='h-6 px-2 py-1'>Down</MyButton>}
                    </td>
                    <td className='px-2 py-1 text-center'>{jr?.exists ? 'Y' : ''}</td>
                    <td className='px-2 py-1 text-right'>{jr?.exists ? jr.count : ''}</td>
                    <td className='px-2 py-1 text-center'>
                      {jr?.exists && bk?.exists && <MyButton onClick={() => confirm('UPLOAD','Upload JSON to BACKUP', () => performSingle('UPLOAD', i))} overrideClass='h-6 px-2 py-1'>Upload</MyButton>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {message && (
        <div className='mt-3 text-xs text-red-700'>{message}</div>
      )}

      <MyConfirmDialog confirmDialog={confirmDialog} setConfirmDialog={setConfirmDialog} />
    </div>
  )
}

//----------------------------------------------------------------------------------------------
//  runSteps — runs a routine's steps in order, stopping at the first that fails
//  Params:  steps — the server actions to run
//  Returns: the outcome; recs is from the last step that reported rows
//----------------------------------------------------------------------------------------------
async function runSteps(steps: (() => Promise<ActionResult>)[]): Promise<Outcome> {
  const outcome: Outcome = { error: '', recs: null, recorded: true, stepsDone: 0 }
  for (const step of steps) {
    const result = await step()
    if (!result.recorded) outcome.recorded = false
    if (!result.ok) {
      outcome.error = result.error
      break
    }
    outcome.recs = result.recs ?? outcome.recs
    outcome.stepsDone++
  }
  return outcome
}
