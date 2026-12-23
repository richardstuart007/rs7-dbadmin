'use client'

//==============================================================================================
//  1) DESCRIPTION
//    DuplicateStepLog — the table of finished steps of one copy, oldest first, from
//    "Process started" to "Process completed" or "Process stopped at <table>".
//
//    Parameters:
//      logs    — the copy's tdba_log rows, in order
//      running — true while that copy is still running
//
//  2) NOTES
//    Failed steps are red with their error text underneath. A copy that is not running and has no
//    final row (the dev server was restarted) is shown as "Did not finish".
//==============================================================================================

import type { DbaLog } from '@/src/actions/dbaLog'
import { DUPLICATE_ACTIONS } from '@/src/lib/constants'
import { formatCount, formatDuration } from '@/src/lib/format'

export default function DuplicateStepLog({ logs, running }: { logs: DbaLog[]; running: boolean }) {
  if (logs.length === 0) return null

  const firstLog  = logs[0]
  const lastLog   = logs[logs.length - 1]
  const startDate = new Date(firstLog.dba_created).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  const outcome   = copyOutcome(lastLog.dba_action, running)
  const displayLogs = logs.map((log, index) => {
    const failed = log.dba_error !== null
    return {
      dba_dbaid:    log.dba_dbaid,
      no:           index + 1,
      time:         new Date(log.dba_created).toLocaleTimeString('en-GB'),
      dba_table:    log.dba_table ?? '',
      dba_action:   log.dba_action,
      actionClass:  failed ? 'text-red-700 font-semibold' : '',
      recs:         log.dba_recs !== null ? formatCount(log.dba_recs) : '',
      duration:     index > 0 ? formatDuration(log.dba_duration_ms) : '',
      failed,
      dba_error:    log.dba_error,
    }
  })

  return (
    <div className='space-y-1'>
      <p className='text-xs'>
        <span className='font-semibold'>Steps</span> — copy {firstLog.dba_group}, {startDate}: <span className={outcome.className}>{outcome.text}</span>
      </p>
      <div className='border rounded bg-white w-fit'>
        <table className='text-xs'>
          <thead>
            <tr>
              <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-gray-50'>No.</th>
              <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>Time</th>
              <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>Table</th>
              <th className='px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'>Step</th>
              <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-gray-50'>Rows</th>
              <th className='px-2 py-1 text-right text-gray-500 font-medium border-b bg-gray-50'>Took</th>
            </tr>
          </thead>
          <tbody>
            {displayLogs.map(log => (
              <tr key={log.dba_dbaid} className='border-b border-gray-100 align-top'>
                <td className='px-2 py-1 text-right tabular-nums text-gray-500'>{log.no}</td>
                <td className='px-2 py-1 tabular-nums'>{log.time}</td>
                <td className='px-2 py-1 font-mono'>{log.dba_table}</td>
                <td className='px-2 py-1 max-w-2xl'>
                  <span className={log.actionClass}>{log.dba_action}</span>
                  {log.failed && <p className='font-mono text-red-700 whitespace-pre-wrap'>{log.dba_error}</p>}
                </td>
                <td className='px-2 py-1 text-right tabular-nums'>{log.recs}</td>
                <td className='px-2 py-1 text-right tabular-nums'>{log.duration}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

//----------------------------------------------------------------------------------------------
//  copyOutcome — how the copy stands, judged from its last step
//  Params:  lastAction — dba_action of the last row; running — whether it is still running
//  Returns: text — the wording; className — its colour
//----------------------------------------------------------------------------------------------
function copyOutcome(lastAction: string, running: boolean): { text: string; className: string } {
  if (running) return { text: 'Running', className: 'text-blue-700 font-semibold' }
  if (lastAction === DUPLICATE_ACTIONS.COMPLETED) return { text: 'Completed', className: 'text-green-700 font-semibold' }
  if (lastAction.startsWith(DUPLICATE_ACTIONS.STOPPED)) return { text: 'Stopped', className: 'text-red-700 font-semibold' }
  return { text: 'Did not finish', className: 'text-red-700 font-semibold' }
}
