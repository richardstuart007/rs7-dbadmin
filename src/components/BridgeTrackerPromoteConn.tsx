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
//    Flow: Copy to Prod (confirm dialog) → the server duplicates every table (dropped and
//    created again from local) and compares both sides; this page only shows its progress.
//    There is no check beforehand (user decision, 2026-12-24): the result at the end shows any
//    table that failed, and it can then be duplicated on its own from the Copy Tables tab.
//    Replacing prod in code is agreed only because local is the full source of truth
//    (docs/archive/PLAN_bridge-tracker-promote.md).
//
//  3) CHANGE HISTORY
//    2026-12-24 — the copy runs on the server; added live progress, the step log, and a button
//                 that fades when unavailable
//    2026-12-24 — Check button and schema comparison removed; Copy to Prod is always available
//    2026-12-24 — tables are dropped and created instead of truncated, with their indexes
//==============================================================================================

import { useState } from 'react'
import { MyButton } from 'rs7-shared/MyButton'
import { MyConfirmDialog } from 'rs7-shared/MyConfirmDialog'
import type { ConfirmDialogInt } from 'rs7-shared/MyConfirmDialog'
import { MyHelp } from 'rs7-shared/MyHelp'
import type { HelpItem } from 'rs7-shared/MyHelp'
import { fetch_max_se_date } from '@/src/actions/bridgeTrackerPromoteActions'
import type { DuplicateStatus } from '@/src/lib/duplicateRun'
import { formatCount } from '@/src/lib/format'
import { useDuplicateRun } from './useDuplicateRun'
import DuplicateProgress from './DuplicateProgress'
import {
  BRIDGE_TRACKER_PROMOTE_SOURCE_KEY,
  BRIDGE_TRACKER_PROMOTE_TARGET_KEY,
  BRIDGE_TRACKER_PROMOTE_TABLES,
  BRIDGE_TRACKER_PROMOTE_GROUP_NAME,
} from '@/src/lib/constants'
import type { ConnectionEntry } from '@/src/types/connections'

const CALLER = 'BridgeTrackerPromoteConn'

const HELP_ITEMS: HelpItem[] = [
  {
    heading: 'Direction',
    body: 'Always rs7-bridge-tracker Local → Production. The direction is fixed and cannot be reversed from this tab.',
  },
  {
    heading: 'Copy to Prod',
    body: 'Makes each prod table an exact copy of the local one: drops it, creates it again with every local row, creates its indexes, then resets the sequence to MAX. Anything that exists only on prod in these tables is removed. Stops at the first failed table, which may be missing on prod: run again, or use Duplicate for that table on the Copy Tables tab.',
  },
  {
    heading: 'Progress',
    body: 'The copy runs on the server, so closing or reloading this page does not stop it; the page picks it up again when opened. Restarting the dev server does interrupt it: run Copy to Prod again. Only one copy can run at a time.',
  },
  {
    heading: 'Steps',
    body: 'Every finished step, from "Process started" to "Process completed", saved in the tdba_log table of dbadmin\'s own database. The latest copy is shown.',
  },
  {
    heading: 'Result',
    body: 'At the end both sides are compared. OK means local and prod have the same number of rows and every local index exists on prod; MISMATCH means they do not.',
  },
  {
    heading: 'Tables',
    body: `Copied: ${BRIDGE_TRACKER_PROMOTE_TABLES.join(', ')}. Not copied: ts0_scraped, ts1_sessions, ts2_results (staging) and xlg_logging.`,
  },
]

const STATUS_LABEL: Record<DuplicateStatus, string> = {
  waiting: 'Waiting',
  copying: 'Copying...',
  done:    'Done',
  error:   'Error',
}

const STATUS_CLASS: Record<DuplicateStatus, string> = {
  waiting: 'text-gray-500',
  copying: 'text-blue-700 font-semibold',
  done:    'text-green-700',
  error:   'text-red-700 font-semibold',
}

export default function BridgeTrackerPromoteConn({ connections }: { connections: ConnectionEntry[] }) {
  const [se_dateLocal, setSe_dateLocal]   = useState<string | null>(null)
  const [se_dateProd, setSe_dateProd]     = useState<string | null>(null)
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogInt>({
    isOpen: false, title: '', subTitle: '', onConfirm: () => {},
  })
  const { run, logs, logsOk, copying, problem, start } = useDuplicateRun({
    group_name: BRIDGE_TRACKER_PROMOTE_GROUP_NAME,
    caller:     CALLER,
    onFinished: loadSe_dates,
  })

  const sourceConn  = connections.find(c => c.key === BRIDGE_TRACKER_PROMOTE_SOURCE_KEY)
  const targetConn  = connections.find(c => c.key === BRIDGE_TRACKER_PROMOTE_TARGET_KEY)
  const sourceLabel = sourceConn?.label ?? BRIDGE_TRACKER_PROMOTE_SOURCE_KEY
  const targetLabel = targetConn?.label ?? BRIDGE_TRACKER_PROMOTE_TARGET_KEY

  //
  //  Values prepared for the JSX below — no calculation inside the markup
  //
  const connMissing      = !sourceConn?.url || !targetConn?.url
  const missingKeys      = [
    !sourceConn?.url ? BRIDGE_TRACKER_PROMOTE_SOURCE_KEY : '',
    !targetConn?.url ? BRIDGE_TRACKER_PROMOTE_TARGET_KEY : '',
  ].filter(k => k).join(', ')
  const copyLabel        = copying ? 'Running...' : 'Copy to Prod'
  const copyDisabled     = connMissing || copying
  const se_dateLocalText = se_dateLocal ?? '—'
  const se_dateProdText  = se_dateProd ?? '—'
  const showSe_dates     = se_dateLocal !== null || se_dateProd !== null
  const displayRows = (run?.rows ?? []).map(r => {
    const isOk        = r.checked && r.sourceAfter !== null && r.sourceAfter === r.targetAfter && r.missingIndexes.length === 0
    const resultClass = isOk ? 'px-1 rounded bg-green-100 text-green-800' : 'px-1 rounded bg-red-100 text-red-800'
    return {
      table:       r.table,
      sourceCount: formatCount(r.sourceCount),
      statusText:  STATUS_LABEL[r.status],
      statusClass: `px-2 py-1 ${STATUS_CLASS[r.status]}`,
      recs:        formatCount(r.recs),
      sourceAfter: formatCount(r.sourceAfter),
      targetAfter: formatCount(r.targetAfter),
      showResult:  r.checked,
      resultText:  isOk ? 'OK' : 'MISMATCH',
      resultClass,
    }
  })
  const showRows = displayRows.length > 0

  //----------------------------------------------------------------------------------------------
  //  handleCopy — opens the confirmation dialog; nothing is written before the user confirms
  //----------------------------------------------------------------------------------------------
  function handleCopy() {
    setConfirmDialog({
      isOpen:    true,
      title:     `Replace ${BRIDGE_TRACKER_PROMOTE_TABLES.length} tables on prod`,
      subTitle:  `FROM ${sourceLabel}  →  TO ${targetLabel}`,
      line1:     'Each prod table is dropped and created again from local, with its rows and indexes.',
      line2:     'Rows that exist only on prod are removed.',
      onConfirm: performCopy,
    })
  }

  //----------------------------------------------------------------------------------------------
  //  performCopy — starts the copy on the server
  //----------------------------------------------------------------------------------------------
  async function performCopy() {
    setConfirmDialog(prev => ({ ...prev, isOpen: false }))
    if (!sourceConn?.url || !targetConn?.url) return
    await start({
      sourceUrl: sourceConn.url,
      targetUrl: targetConn.url,
      sourceKey: sourceConn.key,
      targetKey: targetConn.key,
      sourceLabel,
      targetLabel,
      tables:    BRIDGE_TRACKER_PROMOTE_TABLES,
    })
  }

  //----------------------------------------------------------------------------------------------
  //  loadSe_dates — reads the latest se_date on both sides after a copy
  //----------------------------------------------------------------------------------------------
  async function loadSe_dates() {
    if (!sourceConn?.url || !targetConn?.url) return
    const [localDate, prodDate] = await Promise.all([
      fetch_max_se_date({ url: sourceConn.url, caller: CALLER, label: sourceLabel }),
      fetch_max_se_date({ url: targetConn.url, caller: CALLER, label: targetLabel }),
    ])
    setSe_dateLocal(localDate)
    setSe_dateProd(prodDate)
  }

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
        <MyButton onClick={handleCopy} overrideClass='h-6 px-2 py-2 bg-red-500 hover:bg-red-600 shrink-0' disabled={copyDisabled} aria-disabled={copyDisabled}>
          {copyLabel}
        </MyButton>
      </div>

      {showSe_dates && (
        <p className='text-xs'>Latest se_date (tse_sessions) — local {se_dateLocalText}, prod {se_dateProdText}</p>
      )}

      {showRows && (
        <div className='border rounded bg-white w-fit'>
          <table className='text-xs'>
            <thead>
              <tr>
                <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>Table</th>
                <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-blue-50'>Local rows</th>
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
                  <td className='px-2 py-1 text-right tabular-nums bg-blue-50'>{r.sourceCount}</td>
                  <td className={r.statusClass}>{r.statusText}</td>
                  <td className='px-2 py-1 text-right tabular-nums'>{r.recs}</td>
                  <td className='px-2 py-1 text-right tabular-nums bg-blue-50'>{r.sourceAfter}</td>
                  <td className='px-2 py-1 text-right tabular-nums bg-orange-50'>{r.targetAfter}</td>
                  <td className='px-2 py-1'>
                    {r.showResult && <span className={r.resultClass}>{r.resultText}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <DuplicateProgress run={run} logs={logs} logsOk={logsOk} problem={problem} />

      <MyConfirmDialog confirmDialog={confirmDialog} setConfirmDialog={setConfirmDialog} />
    </div>
  )
}
