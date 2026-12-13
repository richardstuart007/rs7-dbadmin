'use client'

//==============================================================================================
//  1) DESCRIPTION
//    BridgeTrackerPromoteConn — the "Bridge Tracker → Prod" tab: replaces rs7-bridge-tracker's
//    prod tables with the local ones in one confirmed run. Direction and table list are fixed
//    by constants (no pickers), so it cannot run the wrong way or against another project.
//
//    Parameters:
//      connections — every connection from connections.json; the source / target are found
//                    by BRIDGE_TRACKER_PROMOTE_SOURCE_KEY / _TARGET_KEY
//
//  2) NOTES
//    Flow: Check (schema compare + row counts + latest se_date) → Copy (confirm dialog) →
//    per table: truncate prod, copy local (pg_dump → psql), repair sequence → stop at the first
//    failure → re-count both sides and show OK / MISMATCH per table.
//    Copy is only enabled after a clean Check, and a finished run needs a new Check before
//    another Copy. Replacing prod in code is agreed only because local is the full source of
//    truth (docs/plans/PLAN_bridge-tracker-promote.md).
//==============================================================================================

import { useState } from 'react'
import { MyButton } from 'rs7-shared/MyButton'
import { MyConfirmDialog } from 'rs7-shared/MyConfirmDialog'
import type { ConfirmDialogInt } from 'rs7-shared/MyConfirmDialog'
import { MyHelp } from 'rs7-shared/MyHelp'
import type { HelpItem } from 'rs7-shared/MyHelp'
import { compare_tables } from '@/src/actions/copyTablesActions'
import { fetchTableCountsFromUrl } from '@/src/actions/schemaSyncActions'
import { promote_table, fetch_max_se_date, promote_log } from '@/src/actions/bridgeTrackerPromoteActions'
import { lineDiff, DiffPreBlock, statusMeta } from './SchemaSyncConn'
import {
  BRIDGE_TRACKER_PROMOTE_SOURCE_KEY,
  BRIDGE_TRACKER_PROMOTE_TARGET_KEY,
  BRIDGE_TRACKER_PROMOTE_TABLES,
} from '@/src/lib/constants'
import type { ConnectionEntry } from '@/src/types/connections'

const CALLER = 'BridgeTrackerPromoteConn'

const HELP_ITEMS: HelpItem[] = [
  {
    heading: 'Direction',
    body: 'Always rs7-bridge-tracker Local → Production. The direction is fixed and cannot be reversed from this tab.',
  },
  {
    heading: 'Check',
    body: 'Compares the table definitions on both sides. If any table differs, the differences are shown and nothing can be copied. Otherwise shows the row counts on each side and the latest se_date in tse_sessions.',
  },
  {
    heading: 'Copy to Prod',
    body: 'Replaces each prod table completely: empties it, copies every local row (same ids), then resets the sequence to MAX. Rows that exist only on prod are removed. Stops at the first failed table — fix the problem and run again.',
  },
  {
    heading: 'Tables',
    body: `Copied: ${BRIDGE_TRACKER_PROMOTE_TABLES.join(', ')}. Not copied: ts0_scraped, ts1_sessions, ts2_results (staging) and xlg_logging.`,
  },
]

type PromoteStatus = 'waiting' | 'copying' | 'done' | 'error' | 'not_run'

type PromoteRow = {
  table:      string
  localCount: number | null
  prodCount:  number | null
  status:     PromoteStatus
  rowsCopied: number | null
  localAfter: number | null
  prodAfter:  number | null
}

type SchemaDiffRow = {
  table:     string
  status:    string
  sourceDDL: string
  targetDDL: string
}

const STATUS_LABEL: Record<PromoteStatus, string> = {
  not_run: '—',
  waiting: 'Waiting',
  copying: 'Copying...',
  done:    'Done',
  error:   'Error',
}

const STATUS_CLASS: Record<PromoteStatus, string> = {
  not_run: 'text-gray-400',
  waiting: 'text-gray-500',
  copying: 'text-blue-700 font-semibold',
  done:    'text-green-700',
  error:   'text-red-700 font-semibold',
}

export default function BridgeTrackerPromoteConn({ connections }: { connections: ConnectionEntry[] }) {
  const [rows, setRows]                   = useState<PromoteRow[]>([])
  const [schemaDiffs, setSchemaDiffs]     = useState<SchemaDiffRow[]>([])
  const [se_dateLocal, setSe_dateLocal]   = useState<string | null>(null)
  const [se_dateProd, setSe_dateProd]     = useState<string | null>(null)
  const [checkPassed, setCheckPassed]     = useState(false)
  const [runFinished, setRunFinished]     = useState(false)
  const [running, setRunning]             = useState(false)
  const [runningKey, setRunningKey]       = useState<string | null>(null)
  const [message, setMessage]             = useState('')
  const [errorDetail, setErrorDetail]     = useState('')
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogInt>({
    isOpen: false, title: '', subTitle: '', onConfirm: () => {},
  })

  const sourceConn = connections.find(c => c.key === BRIDGE_TRACKER_PROMOTE_SOURCE_KEY)
  const targetConn = connections.find(c => c.key === BRIDGE_TRACKER_PROMOTE_TARGET_KEY)
  const sourceLabel = sourceConn?.label ?? BRIDGE_TRACKER_PROMOTE_SOURCE_KEY
  const targetLabel = targetConn?.label ?? BRIDGE_TRACKER_PROMOTE_TARGET_KEY

  //
  //  Values prepared for the JSX below — no calculation inside the markup
  //
  const connMissing     = !sourceConn?.url || !targetConn?.url
  const missingKeys     = [
    !sourceConn?.url ? BRIDGE_TRACKER_PROMOTE_SOURCE_KEY : '',
    !targetConn?.url ? BRIDGE_TRACKER_PROMOTE_TARGET_KEY : '',
  ].filter(k => k).join(', ')
  const checkLabel      = runningKey === 'check' ? 'Running...' : 'Check'
  const copyLabel       = runningKey === 'copy' ? 'Running...' : 'Copy to Prod'
  const checkDisabled   = connMissing || running
  const copyDisabled    = connMissing || running || !checkPassed
  const showSchemaDiffs = schemaDiffs.length > 0
  const showRows        = rows.length > 0
  const showMessage     = message !== ''
  const showError       = errorDetail !== ''
  const se_dateLocalText = se_dateLocal ?? '—'
  const se_dateProdText  = se_dateProd ?? '—'
  const se_dateNewer     = se_dateLocal !== null && se_dateProd !== null && se_dateLocal > se_dateProd
  const se_dateClass     = se_dateNewer ? 'text-green-700 font-semibold' : 'text-gray-600'
  const schemaDiffViews  = schemaDiffs.map(d => {
    const { srcLines, tgtLines } = lineDiff(d.sourceDDL, d.targetDDL)
    const meta = statusMeta(d.status)
    return { table: d.table, srcLines, tgtLines, statusLabel: meta.label, statusClass: `px-1 rounded ${meta.className}` }
  })
  const displayRows = rows.map(r => {
    const hasAfter   = r.localAfter !== null && r.prodAfter !== null
    const countsOk   = hasAfter && r.localAfter === r.prodAfter
    const resultText = hasAfter ? (countsOk ? 'OK' : 'MISMATCH') : ''
    const resultClass = countsOk ? 'px-1 rounded bg-green-100 text-green-800' : 'px-1 rounded bg-red-100 text-red-800'
    return {
      table:       r.table,
      localCount:  formatCount(r.localCount),
      prodCount:   formatCount(r.prodCount),
      statusText:  STATUS_LABEL[r.status],
      statusClass: `px-2 py-1 ${STATUS_CLASS[r.status]}`,
      rowsCopied:  formatCount(r.rowsCopied),
      localAfter:  formatCount(r.localAfter),
      prodAfter:   formatCount(r.prodAfter),
      showResult:  hasAfter,
      resultText,
      resultClass,
    }
  })

  //----------------------------------------------------------------------------------------------
  //  handleCheck — schema compare, row counts and latest se_date on both sides
  //----------------------------------------------------------------------------------------------
  async function handleCheck() {
    if (!sourceConn?.url || !targetConn?.url) return
    setRunning(true)
    setRunningKey('check')
    setMessage('Checking...')
    setErrorDetail('')
    setRows([])
    setSchemaDiffs([])
    setCheckPassed(false)
    setRunFinished(false)
    try {
      const comparison = await compare_tables({
        sourceUrl:   sourceConn.url,
        targetUrl:   targetConn.url,
        caller:      CALLER,
        sourceLabel,
        targetLabel,
      })
      //
      //  Only the promoted tables matter; a promoted table missing from the comparison
      //  altogether is treated as a schema difference too
      //
      const diffs: SchemaDiffRow[] = []
      const checkedRows: PromoteRow[] = []
      for (const table of BRIDGE_TRACKER_PROMOTE_TABLES) {
        const match = comparison.find(c => c.table === table)
        if (!match || match.status !== 'identical') {
          diffs.push({
            table,
            status:    match?.status ?? 'only_in_target',
            sourceDDL: match?.sourceDDL ?? '',
            targetDDL: match?.targetDDL ?? '',
          })
        }
        checkedRows.push({
          table,
          localCount: match?.sourceCount ?? null,
          prodCount:  match?.targetCount ?? null,
          status:     'not_run',
          rowsCopied: null,
          localAfter: null,
          prodAfter:  null,
        })
      }

      const [localDate, prodDate] = await Promise.all([
        fetch_max_se_date({ url: sourceConn.url, caller: CALLER, label: sourceLabel }),
        fetch_max_se_date({ url: targetConn.url, caller: CALLER, label: targetLabel }),
      ])
      setSe_dateLocal(localDate)
      setSe_dateProd(prodDate)
      setSchemaDiffs(diffs)
      setRows(checkedRows)

      const passed = diffs.length === 0
      setCheckPassed(passed)
      const checkMessage = passed
        ? `Check passed — ${checkedRows.length} tables ready to copy`
        : `Schema differs for ${diffs.length} table(s) — nothing can be copied until they match`
      setMessage(checkMessage)
    } catch (error) {
      setMessage(`Check failed: ${(error as Error).message}`)
    } finally {
      setRunning(false)
      setRunningKey(null)
    }
  }

  //----------------------------------------------------------------------------------------------
  //  handleCopy — opens the confirmation dialog; nothing is written before the user confirms
  //----------------------------------------------------------------------------------------------
  function handleCopy() {
    setConfirmDialog({
      isOpen:    true,
      title:     `Replace ${BRIDGE_TRACKER_PROMOTE_TABLES.length} tables on prod`,
      subTitle:  `FROM ${sourceLabel}  →  TO ${targetLabel}`,
      line1:     `Latest se_date — local ${se_dateLocalText}, prod ${se_dateProdText}`,
      line2:     'Each prod table is emptied and refilled from local.',
      line3:     'Rows that exist only on prod are removed.',
      onConfirm: performCopy,
    })
  }

  //----------------------------------------------------------------------------------------------
  //  performCopy — replaces each table in order, stops at the first failure, then re-counts
  //----------------------------------------------------------------------------------------------
  async function performCopy() {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    if (!sourceConn?.url || !targetConn?.url) return
    setRunning(true)
    setRunningKey('copy')
    setErrorDetail('')
    setRows(prev => prev.map(r => ({ ...r, status: 'waiting', rowsCopied: null, localAfter: null, prodAfter: null })))

    const tables = BRIDGE_TRACKER_PROMOTE_TABLES
    await promote_log({ msg: `[${sourceLabel} → ${targetLabel}] start — ${tables.length} table(s): ${tables.join(', ')}`, caller: CALLER })

    let copiedCount = 0
    let failedTable = ''
    let failedMsg   = ''
    try {
      for (const table of tables) {
        setMessage(`Copying ${table} (${copiedCount + 1} of ${tables.length})...`)
        updateRow(table, { status: 'copying' })
        const result = await promote_table({
          sourceUrl: sourceConn.url,
          targetUrl: targetConn.url,
          table,
          sourceLabel,
          targetLabel,
          caller: CALLER,
        })
        if (!result.success) {
          updateRow(table, { status: 'error', rowsCopied: result.rowsCopied })
          failedTable = table
          failedMsg   = result.message
          break
        }
        updateRow(table, { status: 'done', rowsCopied: result.rowsCopied })
        copiedCount++
      }
    } catch (error) {
      failedTable = failedTable || 'run'
      failedMsg   = (error as Error).message
    }

    //
    //  Re-count both sides so every table shows local = prod (OK) or MISMATCH
    //
    const [localAfter, prodAfter, prodDate] = await Promise.all([
      fetchTableCountsFromUrl(sourceConn.url, tables, CALLER, sourceLabel),
      fetchTableCountsFromUrl(targetConn.url, tables, CALLER, targetLabel),
      fetch_max_se_date({ url: targetConn.url, caller: CALLER, label: targetLabel }),
    ])
    setRows(prev => prev.map(r => ({
      ...r,
      localAfter: localAfter[r.table] ?? null,
      prodAfter:  prodAfter[r.table] ?? null,
    })))
    setSe_dateProd(prodDate)

    const mismatched = tables.filter(t => localAfter[t] !== prodAfter[t])
    const outcome = failedTable
      ? `[${sourceLabel} → ${targetLabel}] stopped at ${failedTable} after ${copiedCount}/${tables.length} table(s): ${failedMsg}`
      : `[${sourceLabel} → ${targetLabel}] completed — ${copiedCount}/${tables.length} table(s) copied, ${mismatched.length} count mismatch(es)${mismatched.length ? ': ' + mismatched.join(', ') : ''}`
    const severity = failedTable || mismatched.length ? 'E' : 'I'
    await promote_log({ msg: outcome, severity, caller: CALLER })

    const finalMessage = failedTable
      ? `Stopped at ${failedTable} — ${copiedCount} of ${tables.length} tables copied`
      : `Copy finished — ${copiedCount} of ${tables.length} tables copied, ${mismatched.length} mismatch(es)`
    setMessage(finalMessage)
    setErrorDetail(failedMsg)
    setCheckPassed(false)
    setRunFinished(true)
    setRunning(false)
    setRunningKey(null)
  }

  //----------------------------------------------------------------------------------------------
  //  updateRow — patches one table's row in the progress table
  //  Params: table — row to change; patch — fields to overwrite
  //----------------------------------------------------------------------------------------------
  function updateRow(table: string, patch: Partial<PromoteRow>) {
    setRows(prev => prev.map(r => (r.table === table ? { ...r, ...patch } : r)))
  }

  const showRunAgainNote = runFinished

  return (
    <div className='space-y-4'>
      <div className='flex items-center gap-2'>
        <MyHelp items={HELP_ITEMS} title='Bridge Tracker → Prod Help' label='Help' />
      </div>

      <div className='text-xs space-y-1'>
        <p><span className='font-semibold w-16 inline-block'>From</span>{sourceLabel}</p>
        <p><span className='font-semibold w-16 inline-block'>To</span><span className='font-semibold text-red-700'>{targetLabel}</span></p>
      </div>

      {connMissing && (
        <p className='text-xs font-bold text-red-700'>⚠ Missing connection(s) in connections.json: {missingKeys}</p>
      )}

      <div className='flex items-center gap-2'>
        <MyButton onClick={handleCheck} overrideClass='h-6 px-2 py-2 shrink-0' disabled={checkDisabled}>
          {checkLabel}
        </MyButton>
        <MyButton onClick={handleCopy} overrideClass='h-6 px-2 py-2 bg-red-500 hover:bg-red-600 shrink-0' disabled={copyDisabled}>
          {copyLabel}
        </MyButton>
      </div>

      {showMessage && <p className='text-xs text-red-700'>{message}</p>}
      {showError && <p className='text-xs font-mono text-red-700 whitespace-pre-wrap'>{errorDetail}</p>}
      {showRunAgainNote && <p className='text-xs text-gray-500'>Run Check again before another copy.</p>}

      {showSchemaDiffs && (
        <div className='space-y-3'>
          <p className='text-xs font-semibold text-red-700'>Schema differences — copy blocked</p>
          {schemaDiffViews.map(d => (
            <div key={d.table} className='border rounded bg-white p-2'>
              <p className='text-xs font-mono font-semibold mb-1'>
                {d.table} <span className={d.statusClass}>{d.statusLabel}</span>
              </p>
              <div className='flex gap-2 items-start'>
                <div className='flex-1'>
                  <p className='text-xs font-semibold text-gray-600 mb-1'>{sourceLabel}</p>
                  <DiffPreBlock lines={d.srcLines} highlightClass='bg-blue-200 text-blue-900' />
                </div>
                <div className='flex-1'>
                  <p className='text-xs font-semibold text-gray-600 mb-1'>{targetLabel}</p>
                  <DiffPreBlock lines={d.tgtLines} highlightClass='bg-orange-200 text-orange-900' />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {showRows && (
        <div className='space-y-2'>
          <p className='text-xs'>
            Latest se_date (tse_sessions) — local <span className={se_dateClass}>{se_dateLocalText}</span>, prod <span className='text-gray-600'>{se_dateProdText}</span>
          </p>
          <div className='border rounded bg-white w-fit'>
            <table className='text-xs'>
              <thead>
                <tr>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>Table</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-blue-50'>Local rows</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-orange-50'>Prod rows</th>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b'>Status</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b'>Rows copied</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-blue-50'>Local after</th>
                  <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-orange-50'>Prod after</th>
                  <th className='px-2 py-1 text-left text-gray-500 font-medium border-b'>Result</th>
                </tr>
              </thead>
              <tbody>
                {displayRows.map(r => (
                  <tr key={r.table} className='border-b border-gray-100'>
                    <td className='px-2 py-1 font-mono bg-gray-50'>{r.table}</td>
                    <td className='px-2 py-1 text-right tabular-nums bg-blue-50'>{r.localCount}</td>
                    <td className='px-2 py-1 text-right tabular-nums bg-orange-50'>{r.prodCount}</td>
                    <td className={r.statusClass}>{r.statusText}</td>
                    <td className='px-2 py-1 text-right tabular-nums'>{r.rowsCopied}</td>
                    <td className='px-2 py-1 text-right tabular-nums bg-blue-50'>{r.localAfter}</td>
                    <td className='px-2 py-1 text-right tabular-nums bg-orange-50'>{r.prodAfter}</td>
                    <td className='px-2 py-1'>
                      {r.showResult && <span className={r.resultClass}>{r.resultText}</span>}
                    </td>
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
//  formatCount — thousands-separated count, or '—' when there is no value
//  Params:  n — the count, or null
//  Returns: display text
//----------------------------------------------------------------------------------------------
function formatCount(n: number | null): string {
  const text = n !== null ? n.toLocaleString() : '—'
  return text
}
