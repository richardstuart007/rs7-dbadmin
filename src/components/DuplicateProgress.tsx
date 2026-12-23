'use client'

//==============================================================================================
//  1) DESCRIPTION
//    DuplicateProgress — what a duplicate run is doing now, how it ended, and its finished steps.
//
//    Parameters:
//      run     — the live state from useDuplicateRun, or null
//      logs    — its finished steps
//      logsOk  — false when tdba_log could not be read
//      problem — why the run could not be started or followed, otherwise ''
//==============================================================================================

import type { DbaLog } from '@/src/actions/dbaLog'
import type { DuplicateRun } from '@/src/lib/duplicateRun'
import { formatCount, formatDuration } from '@/src/lib/format'
import DuplicateStepLog from './DuplicateStepLog'

export default function DuplicateProgress({ run, logs, logsOk, problem }: {
  run:     DuplicateRun | null
  logs:    DbaLog[]
  logsOk:  boolean
  problem: string
}) {
  const running       = run?.running ?? false
  const progressText  = run ? describeProgress(run) : ''
  const elapsedText   = run ? formatDuration(run.duration_ms) : ''
  const warning       = run?.warning ?? ''
  const outcome       = run?.outcome ?? ''
  const showProblem   = problem !== ''
  const showWarning   = warning !== ''
  const showOutcome   = !running && outcome !== ''
  const showLogsError = !logsOk

  return (
    <div className='space-y-2'>
      {running && (
        <p className='text-xs font-semibold text-blue-700 tabular-nums'>{progressText} — elapsed {elapsedText}</p>
      )}
      {showProblem && <p className='text-xs text-red-700'>{problem}</p>}
      {showWarning && <p className='text-xs text-amber-700'>⚠ {warning}</p>}
      {showOutcome && <p className='text-xs font-semibold'>{outcome}</p>}
      {showLogsError && <p className='text-xs text-red-700'>The step history could not be read — does the tdba_log table exist in dbadmin&apos;s own database?</p>}
      <DuplicateStepLog logs={logs} running={running} />
    </div>
  )
}

//----------------------------------------------------------------------------------------------
//  describeProgress — what a run is doing right now, e.g.
//  'Table 3 of 11: tre_results — creating and loading on target, 12,000 of 45,000 rows'
//  Params:  run — the live state
//  Returns: display text
//----------------------------------------------------------------------------------------------
function describeProgress(run: DuplicateRun): string {
  if (!run.table) {
    const stepText = run.step.charAt(0).toUpperCase() + run.step.slice(1)
    return stepText
  }
  const sourceCount = run.rows.find(r => r.table === run.table)?.sourceCount ?? null
  const recsText    = run.recs !== null ? `, ${formatCount(run.recs)} of ${formatCount(sourceCount)} rows` : ''
  const text        = `Table ${run.tableNo} of ${run.rows.length}: ${run.table} — ${run.step}${recsText}`
  return text
}
