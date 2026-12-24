'use client'

import { useState, Fragment } from 'react'
import { MyButton } from 'rs7-shared/MyButton'
import { MyInput } from 'rs7-shared/MyInput'
import { MyToggle } from 'rs7-shared/MyToggle'
import MySelectMulti from 'rs7-shared/MySelectMulti'
import { MyConfirmDialog } from 'rs7-shared/MyConfirmDialog'
import type { ConfirmDialogInt } from 'rs7-shared/MyConfirmDialog'
import { MyHelp } from 'rs7-shared/MyHelp'
import type { HelpItem } from 'rs7-shared/MyHelp'
import {
  compare_tables,
  copy_tables,
  backup_tables,
  truncate_table,
  drop_table,
  repair_sequence,
  vacuum_table,
} from '@/src/actions/copyTablesActions'
import type { CopyLog, TableComparisonRow } from '@/src/actions/copyTablesActions'
import type { TableStatus } from '@/src/actions/schemaUtils'
import type { DuplicateRun } from '@/src/lib/duplicateRun'
import { DUPLICATE_GROUP_NAME, HISTORY_NOT_SAVED_TEXT } from '@/src/lib/constants'
import { useDuplicateRun } from './useDuplicateRun'
import DuplicateProgress from './DuplicateProgress'
import ConnectionPicker from './ConnectionPicker'
import { statusMeta, STATUS_FILTER_OPTIONS, lineDiff, DiffPreBlock } from './SchemaSyncConn'
import type { ConnectionEntry } from '@/src/types/connections'

const HELP_ITEMS: HelpItem[] = [
  {
    heading: 'Load Tables',
    body: 'Fetches tables from both databases and compares row counts. Source → Target only; changes to the target never affect the source.',
  },
  {
    heading: 'Status',
    body: '"Source Only" — table exists in source but not target. "Different" — exists in both but row counts differ. "In Sync" — exists in both with matching row counts. "Target Only" — exists in target but not source (orphan).',
  },
  {
    heading: 'Copy Tables',
    body: 'Copies selected tables from source to target using pg_dump / psql. Tables with existing rows in target are skipped — use Truncate first to clear them.',
  },
  {
    heading: 'Duplicate',
    body: 'Makes the target table an exact copy of the source table: drops it on the target, creates it again with every source row, creates its indexes and resets its sequence. Works whether or not the table exists on the target. Runs on the server with live progress; each step is shown on the History tab. (On the Backup tab, Duplicate means something else: an empty copy inside one database.)',
  },
  {
    heading: 'Truncate',
    body: 'Removes all rows from the table in the target database, leaving the table structure intact. Useful before re-copying.',
  },
  {
    heading: 'Drop',
    body: 'Permanently deletes the table from the target database.',
  },
  {
    heading: 'Backup',
    body: 'Creates a snapshot copy of selected tables in the target database. Backup names are prefixed with the backup prefix value.',
  },
  {
    heading: 'FK constraints',
    body: 'Foreign-key constraints are bypassed during copy (session_replication_role = replica) and re-enabled automatically when the session ends.',
  },
  {
    heading: 'Sequence repair',
    body: 'After each table copy the sequence (auto-increment) is reset to MAX(pk) so future inserts do not collide with the copied rows.',
  },
  {
    heading: 'History',
    body: 'Copy, Duplicate, Truncate, Drop, Backup, Fix and Vacuum Full are all recorded, whether they work or fail. See the History tab.',
  },
]


//----------------------------------------------------------------------------------------------
//  CopyTableConn — compare and copy tables between databases selected via ConnectionPicker
//----------------------------------------------------------------------------------------------
export default function CopyTableConn({ connections }: { connections: ConnectionEntry[] }) {
  const firstKey  = connections[0]?.key ?? ''
  const secondKey = connections[1]?.key ?? connections[0]?.key ?? ''

  const [sourceKey, setSourceKey]             = useState(firstKey)
  const [targetKey, setTargetKey]             = useState(secondKey)
  const [rows, setRows]                       = useState<TableComparisonRow[]>([])
  const [selectedTables, setSelectedTables]   = useState<Set<string>>(new Set())
  const [copiedTables, setCopiedTables]       = useState<Set<string>>(new Set())
  const [failedTables, setFailedTables]       = useState<Set<string>>(new Set())
  const [logs, setLogs]                       = useState<CopyLog[]>([])
  const [message, setMessage]                 = useState('')
  const [actionRunning, setRunning]           = useState(false)
  const [runningKey, setRunningKey]           = useState<string | null>(null)
  const [backupPrefix, setBackupPrefix]       = useState('')
  const [backupLogs, setBackupLogs]           = useState<CopyLog[]>([])
  const [backupConflicts, setBackupConflicts] = useState<string[]>([])
  const [selectedStatuses, setSelectedStatuses] = useState<TableStatus[]>([])
  const [diffTable, setDiffTable]             = useState('')
  const [confirmDialog, setConfirmDialog]     = useState<ConfirmDialogInt>({
    isOpen: false, title: '', subTitle: '', onConfirm: () => {},
  })

  const duplicate = useDuplicateRun({
    group_name: DUPLICATE_GROUP_NAME,
    caller:     'CopyTableConn',
    onFinished: applyDuplicateToRow,
  })
  //
  //  A duplicate runs on the server, so it blocks this tab's other actions through its own flag
  //
  const running          = actionRunning || duplicate.copying
  const duplicatingTable = duplicate.copying ? (duplicate.run?.rows[0]?.table ?? '') : ''
  const showDuplicate    = duplicate.run !== null || duplicate.problem !== ''

  const sourceConn  = connections.find(c => c.key === sourceKey)
  const targetConn  = connections.find(c => c.key === targetKey)
  const sameConn    = sourceKey && targetKey && sourceKey === targetKey
  const diffProject = sourceConn && targetConn && sourceConn.projectKey !== targetConn.projectKey

  const isAll        = selectedStatuses.length === 0
  const filteredRows = isAll ? rows : rows.filter(r => selectedStatuses.includes(r.status))
  const selectableRows = filteredRows.filter(r => r.status !== 'only_in_target')
  const allSelected    = selectableRows.length > 0 && selectableRows.every(r => selectedTables.has(r.table))
  const totalSourceSize = filteredRows.reduce((sum, r) => sum + (r.sourceSize ?? 0), 0)
  const totalTargetSize = filteredRows.reduce((sum, r) => sum + (r.targetSize ?? 0), 0)

  const statusCounts = rows.reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1
    return acc
  }, {})

  //----------------------------------------------------------------------------------------------
  //  handleSourceChange — when source project changes, syncs target to same project+env
  //----------------------------------------------------------------------------------------------
  function handleSourceChange(key: string) {
    const newConn = connections.find(c => c.key === key)
    const oldConn = connections.find(c => c.key === sourceKey)
    if (newConn && oldConn && newConn.projectKey !== oldConn.projectKey) {
      //
      //  Project changed — keep env if new project has it, otherwise use first env
      //
      const targetEnv   = targetKey.split('.')[1] ?? ''
      const sameEnv     = connections.find(c => c.projectKey === newConn.projectKey && c.key.split('.')[1] === targetEnv)
      const firstForNew = connections.find(c => c.projectKey === newConn.projectKey)
      const newTarget   = sameEnv ?? firstForNew
      if (newTarget) setTargetKey(newTarget.key)
    }
    setSourceKey(key)
    setRows([])
    setSelectedTables(new Set())
    setCopiedTables(new Set())
    setFailedTables(new Set())
    setDiffTable('')
    setLogs([])
    setMessage('')
  }

  //----------------------------------------------------------------------------------------------
  //  handleTargetChange — clears comparison when target connection changes
  //----------------------------------------------------------------------------------------------
  function handleTargetChange(key: string) {
    setTargetKey(key)
    setRows([])
    setSelectedTables(new Set())
    setCopiedTables(new Set())
    setFailedTables(new Set())
    setDiffTable('')
    setLogs([])
    setBackupLogs([])
    setBackupConflicts([])
    setMessage('')
  }

  //----------------------------------------------------------------------------------------------
  //  handleLoad — calls compare_tables to populate the comparison table
  //----------------------------------------------------------------------------------------------
  async function handleLoad() {
    if (!sourceConn?.url || !targetConn?.url) return
    setMessage('Loading tables...')
    setRunning(true)
    setRunningKey('load')
    setRows([])
    setSelectedTables(new Set())
    setCopiedTables(new Set())
    setFailedTables(new Set())
    setDiffTable('')
    setLogs([])
    try {
      const result = await compare_tables({
        sourceUrl:   sourceConn.url,
        targetUrl:   targetConn.url,
        caller:      'CopyTableConn',
        sourceLabel: sourceConn.label,
        targetLabel: targetConn.label,
      })
      setRows(result)
      setMessage(`Loaded ${result.length} table${result.length !== 1 ? 's' : ''}`)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleRefresh — re-runs compare_tables silently after a mutating action
  //----------------------------------------------------------------------------------------------
  async function handleRefresh() {
    if (!sourceConn?.url || !targetConn?.url) return
    try {
      const result = await compare_tables({
        sourceUrl:   sourceConn.url,
        targetUrl:   targetConn.url,
        caller:      'CopyTableConn',
        sourceLabel: sourceConn.label,
        targetLabel: targetConn.label,
      })
      setRows(result)
    } catch {
      //
      //  silent — a failed refresh does not overwrite the action result message
      //
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleCopy — shows confirmation dialog before performing bulk copy
  //----------------------------------------------------------------------------------------------
  function handleCopy() {
    const tableList = Array.from(selectedTables)
    const preview   = tableList.slice(0, 5).join(', ') + (tableList.length > 5 ? `, … (+${tableList.length - 5} more)` : '')
    setConfirmDialog({
      isOpen:    true,
      title:     `Copy ${tableList.length} table${tableList.length !== 1 ? 's' : ''}`,
      subTitle:  `FROM ${sourceConn?.label ?? ''}  →  TO ${targetConn?.label ?? ''}`,
      line1:     preview,
      line2:     'Tables with existing rows in target will be skipped.',
      line3:     'To replace: Truncate the target table first.',
      onConfirm: performCopy,
    })
  }

  //----------------------------------------------------------------------------------------------
  //  performCopy — calls copy_tables server action then refreshes counts
  //----------------------------------------------------------------------------------------------
  async function performCopy() {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    if (!sourceConn?.url || !targetConn?.url) {
      setMessage('Source or target connection URL is missing')
      return
    }
    setMessage('Copying tables...')
    setRunning(true)
    setRunningKey('copy')
    setLogs([])
    const tableList = Array.from(selectedTables)
    try {
      const result = await copy_tables({
        sourceUrl:   sourceConn.url,
        targetUrl:   targetConn.url,
        sourceKey:   sourceConn.key,
        targetKey:   targetConn.key,
        tables:      tableList,
        sourceLabel: sourceConn.label,
        targetLabel: targetConn.label,
        caller:      'CopyTableConn',
      })
      setLogs(result.logs)
      setMessage(withHistoryWarning(result.success ? 'Copy completed successfully' : 'Copy completed with errors — see the Copy Log', result.recorded))
      //
      //  Derive per-table outcome from the log details, which are
      //  formatted as "<table> — <message>" for every event
      //
      const failed = new Set(
        result.logs
          .filter(l => l.event === 'ERROR' || l.event === 'SKIPPED')
          .map(l => l.detail.split(' — ')[0])
      )
      setFailedTables(failed)
      setCopiedTables(new Set(tableList.filter(t => !failed.has(t))))
      setSelectedTables(new Set())
      await handleRefresh()
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleTruncate — shows confirmation before removing all rows from a target table
  //----------------------------------------------------------------------------------------------
  function handleTruncate(table: string) {
    setConfirmDialog({
      isOpen:    true,
      title:     `Truncate ${table}`,
      subTitle:  `Remove all rows from ${targetConn?.label ?? ''}`,
      line1:     'The table structure is preserved.',
      onConfirm: () => performTruncate(table),
    })
  }

  //----------------------------------------------------------------------------------------------
  //  performTruncate — calls truncate_table server action then refreshes counts
  //----------------------------------------------------------------------------------------------
  async function performTruncate(table: string) {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    if (!targetConn?.url) return
    setRunning(true)
    setRunningKey(`truncate-${table}`)
    setMessage(`Truncating ${table}...`)
    try {
      const result = await truncate_table({ targetUrl: targetConn.url, targetKey: targetConn.key, table, caller: 'CopyTableConn', label: targetConn.label })
      setMessage(withHistoryWarning(result.success ? `${table} truncated` : `Truncate failed: ${result.message}`, result.recorded))
      setCopiedTables(prev => { const next = new Set(prev); next.delete(table); return next })
      setFailedTables(prev => { const next = new Set(prev); next.delete(table); return next })
      //
      //  Update just this row instead of re-running the full comparison (two pg_dumps plus
      //  eight metadata queries took 10+ seconds). Refresh still gives exact values.
      //
      if (result.success) applyTruncateToRow(table)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleDrop — shows confirmation before permanently deleting a target table
  //----------------------------------------------------------------------------------------------
  function handleDrop(table: string) {
    setConfirmDialog({
      isOpen:    true,
      title:     `Drop ${table}`,
      subTitle:  `Permanently delete from ${targetConn?.label ?? ''}`,
      line1:     'This cannot be undone.',
      onConfirm: () => performDrop(table),
    })
  }

  //----------------------------------------------------------------------------------------------
  //  performDrop — calls drop_table server action then refreshes counts
  //----------------------------------------------------------------------------------------------
  async function performDrop(table: string) {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    if (!targetConn?.url) return
    setRunning(true)
    setRunningKey(`drop-${table}`)
    setMessage(`Dropping ${table}...`)
    try {
      const result = await drop_table({ targetUrl: targetConn.url, targetKey: targetConn.key, table, caller: 'CopyTableConn', label: targetConn.label })
      setMessage(withHistoryWarning(result.success ? `${table} dropped` : `Drop failed: ${result.message}`, result.recorded))
      setSelectedTables(prev => { const next = new Set(prev); next.delete(table); return next })
      setCopiedTables(prev => { const next = new Set(prev); next.delete(table); return next })
      setFailedTables(prev => { const next = new Set(prev); next.delete(table); return next })
      //
      //  Update just this row instead of re-running the full comparison (two pg_dumps plus
      //  eight metadata queries took 10+ seconds). Refresh still gives exact values.
      //
      if (result.success) applyDropToRows(table)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleDuplicate — shows confirmation before replacing a target table with the source one
  //  Params: table — the table to duplicate
  //----------------------------------------------------------------------------------------------
  function handleDuplicate(table: string) {
    setConfirmDialog({
      isOpen:    true,
      title:     `Duplicate ${table}`,
      subTitle:  `FROM ${sourceConn?.label ?? ''}  →  TO ${targetConn?.label ?? ''}`,
      line1:     'The target table is dropped and created again from source, with its rows and indexes.',
      line2:     'Rows that exist only on the target are removed. This cannot be undone.',
      line3:     diffProject ? '⚠ Source and target are different projects.' : undefined,
      onConfirm: () => performDuplicate(table),
    })
  }

  //----------------------------------------------------------------------------------------------
  //  performDuplicate — starts the duplicate on the server; useDuplicateRun follows it
  //  Params: table — the table to duplicate
  //----------------------------------------------------------------------------------------------
  async function performDuplicate(table: string) {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    if (!sourceConn?.url || !targetConn?.url) return
    setMessage('')
    await duplicate.start({
      sourceUrl:   sourceConn.url,
      targetUrl:   targetConn.url,
      sourceKey:   sourceConn.key,
      targetKey:   targetConn.key,
      sourceLabel: sourceConn.label,
      targetLabel: targetConn.label,
      tables:      [table],
    })
  }

  //----------------------------------------------------------------------------------------------
  //  applyDuplicateToRow — shows a finished duplicate in the comparison, if it is still for the
  //  selected source and target
  //  Params: run — the finished run
  //  As after a truncate, the target size / max id / next seq are blanked; Refresh shows them.
  //----------------------------------------------------------------------------------------------
  function applyDuplicateToRow(run: DuplicateRun) {
    if (run.sourceKey !== sourceKey || run.targetKey !== targetKey) return
    const [done] = run.rows
    const failed = run.error !== ''
    setRows(prev => prev.map(r => {
      if (r.table !== done.table || !done.checked) return r
      const updated: TableComparisonRow = {
        ...r,
        status:        failed ? (done.targetAfter === null ? 'only_in_source' : r.status) : 'identical',
        sourceCount:   done.sourceAfter,
        targetCount:   done.targetAfter,
        targetMaxId:   null,
        targetNextSeq: null,
        targetSize:    null,
        targetDDL:     failed ? (done.targetAfter === null ? null : r.targetDDL) : r.sourceDDL,
      }
      return updated
    }))
    setCopiedTables(prev => { const next = new Set(prev); if (failed) next.delete(done.table); else next.add(done.table); return next })
    setFailedTables(prev => { const next = new Set(prev); if (failed) next.add(done.table); else next.delete(done.table); return next })
  }

  //----------------------------------------------------------------------------------------------
  //  applyTruncateToRow — marks a truncated table's target side as empty in the comparison
  //  Params: table — the table just truncated in the target
  //  Target seq / max id / size are blanked rather than guessed; Refresh shows exact values.
  //----------------------------------------------------------------------------------------------
  function applyTruncateToRow(table: string) {
    setRows(prev => prev.map(r => (
      r.table === table
        ? { ...r, targetCount: 0, targetMaxId: null, targetNextSeq: null, targetSize: null }
        : r
    )))
  }

  //----------------------------------------------------------------------------------------------
  //  applyDropToRows — removes a dropped table's target side from the comparison
  //  Params: table — the table just dropped from the target
  //  A table that also exists in source becomes Source Only; a Target Only row is removed.
  //----------------------------------------------------------------------------------------------
  function applyDropToRows(table: string) {
    setRows(prev => prev.flatMap(r => {
      if (r.table !== table) return [r]
      if (r.status === 'only_in_target') return []
      const dropped: TableComparisonRow = {
        ...r,
        status:        'only_in_source',
        targetCount:   null,
        targetNextSeq: null,
        targetMaxId:   null,
        targetSize:    null,
        targetDDL:     null,
      }
      return [dropped]
    }))
    setDiffTable(prev => (prev === table ? '' : prev))
  }

  //----------------------------------------------------------------------------------------------
  //  handleFixSeq — resets a table's sequence to MAX(pk) in the given database
  //----------------------------------------------------------------------------------------------
  async function handleFixSeq(url: string, table: string, side: 'src' | 'tgt') {
    setRunning(true)
    setRunningKey(`fixseq-${side}-${table}`)
    setMessage(`Repairing sequence for ${table}...`)
    const label     = side === 'src' ? sourceConn?.label : targetConn?.label
    const actionKey = side === 'src' ? sourceKey : targetKey
    try {
      const result = await repair_sequence({ targetUrl: url, targetKey: actionKey, table, caller: 'CopyTableConn', label })
      setMessage(withHistoryWarning(result.success ? `${table} — sequence repaired` : `Sequence repair failed: ${result.message}`, result.recorded))
      await handleRefresh()
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleVacuum — runs VACUUM (FULL, ANALYZE) on a table in the given database
  //----------------------------------------------------------------------------------------------
  async function handleVacuum(url: string, table: string, side: 'src' | 'tgt') {
    setRunning(true)
    setRunningKey(`vacuum-${side}-${table}`)
    setMessage(`Vacuuming ${table}...`)
    const label     = side === 'src' ? sourceConn?.label : targetConn?.label
    const actionKey = side === 'src' ? sourceKey : targetKey
    try {
      const result = await vacuum_table({ targetUrl: url, targetKey: actionKey, table, caller: 'CopyTableConn', label })
      setMessage(withHistoryWarning(result.success ? `${table} — vacuum full complete` : `Vacuum failed: ${result.message}`, result.recorded))
      await handleRefresh()
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleBackup — calls backup_tables server action for selected tables in target
  //----------------------------------------------------------------------------------------------
  async function handleBackup() {
    if (!targetConn?.url) return
    setMessage('Creating backups...')
    setRunning(true)
    setRunningKey('backup')
    setBackupLogs([])
    setBackupConflicts([])
    try {
      const tables = Array.from(selectedTables).map(table => ({
        table,
        backupName: `${backupPrefix}_${table}`,
      }))
      const result = await backup_tables({ targetUrl: targetConn.url, targetKey: targetConn.key, tables, caller: 'CopyTableConn', label: targetConn.label })
      if (result.conflicts.length > 0) {
        setBackupConflicts(result.conflicts)
        setMessage('Backup blocked — resolve conflicts before retrying')
      } else {
        setBackupLogs(result.logs)
        const ok      = result.logs.filter(l => l.event === 'BACKUP').length
        const outcome = ok === result.logs.length ? 'Backup completed' : 'Backup completed with errors'
        setMessage(withHistoryWarning(`${outcome}: ${ok} of ${result.logs.length} table${result.logs.length !== 1 ? 's' : ''} backed up in ${targetConn.label}`, result.recorded))
      }
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  toggleTable / toggleAll — checkbox state; target_only rows are excluded from selection
  //----------------------------------------------------------------------------------------------
  function toggleTable(table: string) {
    setSelectedTables(prev => {
      const next = new Set(prev)
      if (next.has(table)) next.delete(table)
      else next.add(table)
      return next
    })
  }

  function toggleAll() {
    if (allSelected) {
      setSelectedTables(new Set())
    } else {
      setSelectedTables(new Set(selectableRows.map(r => r.table)))
    }
  }

  //----------------------------------------------------------------------------------------------
  //  toggleDiff — expands/collapses the inline DDL diff panel for a "Different" row
  //----------------------------------------------------------------------------------------------
  function toggleDiff(table: string) {
    setDiffTable(prev => prev === table ? '' : table)
  }

  return (
    <div className='space-y-4'>
      <div className='flex items-center gap-2'>
        <MyHelp items={HELP_ITEMS} title='Copy Tables Help' label='Help' />
      </div>

      <div className='space-y-2'>
        <ConnectionPicker
          label='Source'
          connections={connections}
          value={sourceKey}
          onChange={handleSourceChange}
        />
        <ConnectionPicker
          label='Target'
          connections={connections}
          value={targetKey}
          onChange={handleTargetChange}
          highlight={!!diffProject}
        />
      </div>

      <div className='flex items-center gap-2 ml-20'>
        {sameConn ? (
          <span className='text-xs font-bold text-red-700'>⚠ Source and target are the same — cannot copy</span>
        ) : (
          <MyButton
            onClick={handleLoad}
            overrideClass='h-6 px-2 py-2 shrink-0'
            disabled={!sourceKey || !targetKey || running}
          >
            {runningKey === 'load' ? 'Running...' : (rows.length > 0 ? 'Refresh' : 'Load Tables')}
          </MyButton>
        )}
      </div>

      {message && <p className='text-xs text-red-700'>{message}</p>}

      {showDuplicate && (
        <DuplicateProgress run={duplicate.run} logs={duplicate.logs} logsOk={duplicate.logsOk} problem={duplicate.problem} />
      )}

      {rows.length > 0 && (
        <div className='space-y-2'>

          {/* Summary badges */}
          <div className='flex items-center gap-3'>
            <p className='text-xs font-semibold'>Tables ({rows.length})</p>
            {(statusCounts.identical      ?? 0) > 0 && <span className='text-xs text-green-700'>{statusCounts.identical} Identical</span>}
            {(statusCounts.different      ?? 0) > 0 && <span className='text-xs text-yellow-700'>{statusCounts.different} Different</span>}
            {(statusCounts.only_in_source ?? 0) > 0 && <span className='text-xs text-blue-700'>{statusCounts.only_in_source} Source Only</span>}
            {(statusCounts.only_in_target ?? 0) > 0 && <span className='text-xs text-orange-700'>{statusCounts.only_in_target} Target Only</span>}
          </div>

          {/* Bulk action bar — visible when tables are selected */}
          {selectedTables.size > 0 && (
            <div className='flex items-center gap-2'>
              <MyButton
                onClick={handleCopy}
                overrideClass='h-6 px-2 py-2 bg-red-500 hover:bg-red-600 shrink-0'
                disabled={running}
              >
                {runningKey === 'copy' ? 'Running...' : `Copy ${selectedTables.size} Tables`}
              </MyButton>
              <MyInput
                overrideClass='w-28 font-mono text-xs h-6'
                type='text'
                value={backupPrefix}
                onChange={e => { setBackupPrefix(e.target.value); setBackupConflicts([]); setBackupLogs([]) }}
                placeholder='backup prefix'
              />
              <MyButton
                onClick={handleBackup}
                overrideClass='h-6 px-2 py-2 bg-amber-500 hover:bg-amber-600 shrink-0'
                disabled={!backupPrefix.trim() || running}
              >
                {runningKey === 'backup' ? 'Running...' : `Backup ${selectedTables.size}`}
              </MyButton>
            </div>
          )}

          {/* Comparison table */}
          <div className='border rounded bg-white w-fit'>
            <table className='text-xs'>
              <thead className='sticky top-0'>
                <tr>
                  <th className='px-2 py-1 border-b bg-gray-50'>
                    <MyToggle
                      inputName='copy_select_all'
                      inputValue={allSelected}
                      onChange={toggleAll}
                      disabled={selectableRows.length === 0}
                    />
                  </th>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>Table</th>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>
                    <MySelectMulti
                      label='Status'
                      options={STATUS_FILTER_OPTIONS}
                      selected={selectedStatuses}
                      onChange={values => setSelectedStatuses(values as TableStatus[])}
                      overrideClass='w-28 md:w-28 h-6 md:h-6'
                    />
                  </th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-blue-50'>Src Size(Mb)</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-blue-50'>
                    {sourceConn?.label ?? 'Source'}
                  </th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-blue-50'>Src Seq</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-orange-50'>Tgt Size(Mb)</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-orange-50'>
                    {targetConn?.label ?? 'Target'}
                  </th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-orange-50'>Tgt Seq</th>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b'>Counts</th>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b'>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.map(r => {
                  const isTargetOnly  = r.status === 'only_in_target'
                  const bothExist     = r.sourceCount !== null && r.targetCount !== null
                  const countsMatch   = bothExist && r.sourceCount === r.targetCount
                  const sourceSeqBad  = r.sourceNextSeq !== null && r.sourceMaxId !== null && r.sourceNextSeq <= r.sourceMaxId
                  const targetSeqBad  = r.targetNextSeq !== null && r.targetMaxId !== null && r.targetNextSeq <= r.targetMaxId
                  const isDifferent = r.status === 'different'
                  const diffOpen    = diffTable === r.table
                  const canDuplicate   = r.status !== 'only_in_target'
                  const duplicateLabel = duplicatingTable === r.table ? 'Running...' : 'Duplicate'
                  return (
                    <Fragment key={r.table}>
                    <tr className='border-b border-gray-100'>
                      <td className='px-2 py-1 text-center bg-gray-50'>
                        {!isTargetOnly && (
                          <MyToggle
                            inputName={`copy_select_${r.table}`}
                            inputValue={selectedTables.has(r.table)}
                            onChange={() => toggleTable(r.table)}
                          />
                        )}
                      </td>
                      <td className={`px-2 py-1 font-mono bg-gray-50 ${r.status === 'identical' ? 'text-gray-500' : 'font-semibold'}`}>
                        <div className='flex items-center gap-1'>
                          {r.table}
                          {copiedTables.has(r.table) && (
                            <span className='px-1 rounded text-xs font-sans font-normal bg-green-100 text-green-800'>Copied</span>
                          )}
                          {failedTables.has(r.table) && (
                            <span className='px-1 rounded text-xs font-sans font-normal bg-red-100 text-red-800'>Error</span>
                          )}
                        </div>
                      </td>
                      <td className='px-2 py-1 bg-gray-50'>
                        <span
                          className={`px-1 rounded ${statusMeta(r.status).className} ${isDifferent ? 'cursor-pointer underline decoration-dotted' : ''}`}
                          onClick={isDifferent ? () => toggleDiff(r.table) : undefined}
                          title={isDifferent ? 'Click to view diff' : undefined}
                        >
                          {statusMeta(r.status).label}
                        </span>
                      </td>
                      <td className='px-2 py-1 text-right tabular-nums text-gray-500 bg-blue-50'>
                        <div className='flex items-center justify-end gap-1'>
                          {r.sourceSize !== null ? r.sourceSize.toLocaleString() : '—'}
                          {r.sourceSize !== null && sourceConn?.url && (
                            <MyButton
                              onClick={() => handleVacuum(sourceConn.url!, r.table, 'src')}
                              overrideClass='h-4 px-1 py-0 text-xs bg-blue-500 hover:bg-blue-600 shrink-0'
                              disabled={running}
                            >
                              {runningKey === `vacuum-src-${r.table}` ? 'Running...' : 'Vacuum Full'}
                            </MyButton>
                          )}
                        </div>
                      </td>
                      <td className='px-2 py-1 text-right tabular-nums text-gray-600 bg-blue-50'>
                        {r.sourceCount !== null ? r.sourceCount.toLocaleString() : '—'}
                      </td>
                      <td className={`px-2 py-1 text-right tabular-nums ${sourceSeqBad ? 'bg-red-50 text-red-700 font-semibold' : 'text-gray-500 bg-blue-50'}`}>
                        <div className='flex items-center justify-end gap-1'>
                          {sourceSeqBad && <span title={`Sequence (${r.sourceNextSeq?.toLocaleString()}) ≤ max id (${r.sourceMaxId?.toLocaleString()})`}>⚠</span>}
                          {r.sourceNextSeq !== null ? r.sourceNextSeq.toLocaleString() : '—'}
                          {sourceSeqBad && sourceConn?.url && (
                            <MyButton
                              onClick={() => handleFixSeq(sourceConn.url!, r.table, 'src')}
                              overrideClass='h-4 px-1 py-0 text-xs bg-red-500 hover:bg-red-600 shrink-0'
                              disabled={running}
                            >
                              {runningKey === `fixseq-src-${r.table}` ? 'Running...' : 'Fix'}
                            </MyButton>
                          )}
                        </div>
                      </td>
                      <td className='px-2 py-1 text-right tabular-nums text-gray-500 bg-orange-50'>
                        <div className='flex items-center justify-end gap-1'>
                          {r.targetSize !== null ? r.targetSize.toLocaleString() : '—'}
                          {r.targetSize !== null && targetConn?.url && (
                            <MyButton
                              onClick={() => handleVacuum(targetConn.url!, r.table, 'tgt')}
                              overrideClass='h-4 px-1 py-0 text-xs bg-blue-500 hover:bg-blue-600 shrink-0'
                              disabled={running}
                            >
                              {runningKey === `vacuum-tgt-${r.table}` ? 'Running...' : 'Vacuum Full'}
                            </MyButton>
                          )}
                        </div>
                      </td>
                      <td className='px-2 py-1 text-right tabular-nums text-gray-600 bg-orange-50'>
                        {r.targetCount !== null ? r.targetCount.toLocaleString() : '—'}
                      </td>
                      <td className={`px-2 py-1 text-right tabular-nums ${targetSeqBad ? 'bg-red-50 text-red-700 font-semibold' : 'text-gray-500 bg-orange-50'}`}>
                        <div className='flex items-center justify-end gap-1'>
                          {targetSeqBad && <span title={`Sequence (${r.targetNextSeq?.toLocaleString()}) ≤ max id (${r.targetMaxId?.toLocaleString()})`}>⚠</span>}
                          {r.targetNextSeq !== null ? r.targetNextSeq.toLocaleString() : '—'}
                          {targetSeqBad && targetConn?.url && (
                            <MyButton
                              onClick={() => handleFixSeq(targetConn.url!, r.table, 'tgt')}
                              overrideClass='h-4 px-1 py-0 text-xs bg-red-500 hover:bg-red-600 shrink-0'
                              disabled={running}
                            >
                              {runningKey === `fixseq-tgt-${r.table}` ? 'Running...' : 'Fix'}
                            </MyButton>
                          )}
                        </div>
                      </td>
                      <td className='px-2 py-1'>
                        {bothExist && (
                          <span className={`px-1 rounded ${countsMatch ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'}`}>
                            {countsMatch ? 'Match' : 'Differs'}
                          </span>
                        )}
                      </td>
                      <td className='px-2 py-1'>
                        <div className='flex items-center gap-1'>
                          {canDuplicate && (
                            <MyButton
                              onClick={() => handleDuplicate(r.table)}
                              overrideClass='h-5 px-1.5 py-0 text-xs bg-red-500 hover:bg-red-600 shrink-0'
                              disabled={running}
                              aria-disabled={running}
                            >
                              {duplicateLabel}
                            </MyButton>
                          )}
                          {r.targetCount !== null && (
                            <>
                            <MyButton
                              onClick={() => handleTruncate(r.table)}
                              overrideClass='h-5 px-1.5 py-0 text-xs bg-amber-500 hover:bg-amber-600 shrink-0'
                              disabled={running}
                            >
                              {runningKey === `truncate-${r.table}` ? 'Running...' : 'Truncate'}
                            </MyButton>
                            <MyButton
                              onClick={() => handleDrop(r.table)}
                              overrideClass='h-5 px-1.5 py-0 text-xs bg-red-500 hover:bg-red-600 shrink-0'
                              disabled={running}
                            >
                              {runningKey === `drop-${r.table}` ? 'Running...' : 'Drop'}
                            </MyButton>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {diffOpen && (() => {
                      const { srcLines, tgtLines } = lineDiff(r.sourceDDL ?? '', r.targetDDL ?? '')
                      return (
                        <tr className='border-b border-gray-100 bg-gray-50'>
                          <td colSpan={11} className='px-2 py-2'>
                            <div className='flex gap-2 items-start'>
                              <div className='flex-1'>
                                <p className='text-xs font-semibold text-gray-600 mb-1'>{sourceConn?.label ?? 'Source'}</p>
                                <DiffPreBlock lines={srcLines} highlightClass='bg-blue-200 text-blue-900' />
                              </div>
                              <div className='flex-1'>
                                <p className='text-xs font-semibold text-gray-600 mb-1'>{targetConn?.label ?? 'Target'}</p>
                                <DiffPreBlock lines={tgtLines} highlightClass='bg-orange-200 text-orange-900' />
                              </div>
                            </div>
                          </td>
                        </tr>
                      )
                    })()}
                    </Fragment>
                  )
                })}
                <tr className='border-t-2 border-gray-300 bg-gray-50 font-semibold'>
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1'>Total</td>
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1 text-right tabular-nums'>{totalSourceSize.toLocaleString()} MB</td>
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1 text-right tabular-nums'>{totalTargetSize.toLocaleString()} MB</td>
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1' />
                  <td className='px-2 py-1' />
                </tr>
              </tbody>
            </table>
          </div>

          {/* Backup feedback */}
          {backupConflicts.length > 0 && (
            <p className='text-xs text-red-700'>
              Already exist — drop before retrying: {backupConflicts.join(', ')}
            </p>
          )}
          {backupLogs.length > 0 && (
            <div className='border rounded bg-white'>
              <table className='min-w-full text-xs'>
                <tbody>
                  {backupLogs.map((log, i) => (
                    <tr key={i} className={log.event === 'ERROR' ? 'text-red-600' : 'text-green-700'}>
                      <td className='px-2 py-0.5'>{log.event}</td>
                      <td className='px-2 py-0.5'>{log.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Copy log */}
      {logs.length > 0 && (
        <div className='mt-2'>
          <div className='flex items-center gap-3 mb-1'>
            <p className='text-xs font-semibold'>Copy Log</p>
            {sourceConn && targetConn && (
              <p className='text-xs text-gray-500'>{sourceConn.label} → {targetConn.label}</p>
            )}
          </div>
          <div className='border rounded bg-white'>
            <table className='min-w-full text-xs'>
              <thead className='bg-gray-100'>
                <tr>
                  <th className='px-2 py-1 text-left'>Event</th>
                  <th className='px-2 py-1 text-left'>Detail</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log, i) => (
                  <tr key={i} className={log.event === 'ERROR' || log.event === 'SKIPPED' ? 'text-red-600' : ''}>
                    <td className='px-2 py-0.5'>{log.event}</td>
                    <td className='px-2 py-0.5'>{log.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <MyConfirmDialog confirmDialog={confirmDialog} setConfirmDialog={setConfirmDialog} />
    </div>
  )
}

//----------------------------------------------------------------------------------------------
//  withHistoryWarning — adds a warning to an action's result when it could not be recorded
//  Params:  text — the result; recorded — whether the history row was saved
//  Returns: the text to show
//----------------------------------------------------------------------------------------------
function withHistoryWarning(text: string, recorded: boolean): string {
  const shown = recorded ? text : `${text}${HISTORY_NOT_SAVED_TEXT}`
  return shown
}
