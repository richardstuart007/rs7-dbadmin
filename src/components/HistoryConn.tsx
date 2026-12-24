'use client'

//==============================================================================================
//  1) DESCRIPTION
//    HistoryConn — the History tab: everything dbadmin has done to a database (tdba_log), newest
//    first. Read-only.
//
//  2) NOTES
//    One click of a button is one group, so rows with the same group number belong together.
//    The filters and paging run in the database, never in the browser. Text filters match any
//    part of the value, in upper or lower case; Group must match exactly.
//    DatabaseToolsConn remounts this on every visit, so it always opens on the latest rows.
//==============================================================================================

import { useState, useEffect, useRef } from 'react'
import { MyInput } from 'rs7-shared/MyInput'
import { MyInputNumeric } from 'rs7-shared/MyInputNumeric'
import { MyHelp } from 'rs7-shared/MyHelp'
import type { HelpItem } from 'rs7-shared/MyHelp'
import MyPaginationFooter from 'rs7-shared/MyPaginationFooter'
import { fetchFiltered } from 'rs7-shared/fetchFiltered'
import { fetchTotalRows } from 'rs7-shared/fetchTotalRows'
import type { Filter } from 'rs7-shared/structures'
import { MySelectRows_valueDftShared, OwnerTableLogging_filterDebounceMs } from 'rs7-shared/constants'
import type { DbaLog } from '@/src/actions/dbaLog'
import { formatDbaLog } from '@/src/lib/formatDbaLog'

const TABLE        = 'tdba_log'
const CALLER       = 'HistoryConn'
const HEADING      = 'px-2 py-1 text-left text-gray-500 font-medium border-b bg-gray-50'
const HEADING_NUM  = 'px-2 py-1 text-right text-gray-500 font-medium border-b bg-gray-50'
const FILTER_CELL  = 'px-2 pt-1 bg-gray-50 font-normal'
const FILTER_INPUT = 'w-full h-6 md:h-6 text-xs'

const HELP_ITEMS: HelpItem[] = [
  {
    heading: 'History',
    body: 'Everything dbadmin has done to a database, newest first. One click of a button is one group, with a row for each table.',
  },
  {
    heading: 'What is recorded',
    body: 'Copy Tables tab: Copy, Duplicate, Truncate, Drop, Backup, Fix (sequence) and Vacuum Full. Bridge Tracker → Prod: Copy to Prod. Backup tab: SeqReset, Duplicate, Clear, Copy, ToBase, Drop and Upload. Compares, refreshes and exports to a file change no database, so they are not recorded.',
  },
  {
    heading: 'Source',
    body: 'The database the rows came from. Empty when the action used only one database.',
  },
  {
    heading: 'Failed actions',
    body: 'Shown in red, with the reason in the Error column.',
  },
  {
    heading: 'Filters',
    body: 'Type in the box above a column. Text matches any part of the value; Group must be the exact number.',
  },
]

export default function HistoryConn() {
  const [filter_group, setFilter_group]           = useState<number | ''>('')
  const [filter_group_name, setFilter_group_name] = useState('')
  const [filter_source, setFilter_source]         = useState('')
  const [filter_target, setFilter_target]         = useState('')
  const [filter_table, setFilter_table]           = useState('')
  const [logs, setLogs]                           = useState<DbaLog[]>([])
  const [totalRows, setTotalRows]                 = useState(0)
  const [currentPage, setCurrentPage]             = useState(1)
  const [rowsPerPage, setRowsPerPage]             = useState<number>(MySelectRows_valueDftShared)
  const [loading, setLoading]                     = useState(true)
  const [problem, setProblem]                     = useState('')

  const filterKey        = JSON.stringify([filter_group, filter_group_name, filter_source, filter_target, filter_table])
  const appliedFilterKey = useRef(filterKey)

  useEffect(() => {
    //
    //  Typing waits for a pause before reading; a page change reads at once. A slower, older
    //  read must not overwrite a newer one, hence "current".
    //
    let current   = true
    const delay   = filterKey !== appliedFilterKey.current ? OwnerTableLogging_filterDebounceMs : 0
    const handler = setTimeout(load, delay)

    async function load() {
      appliedFilterKey.current = filterKey
      setLoading(true)
      const page = await fetchHistoryPage(buildFilters(), rowsPerPage, (currentPage - 1) * rowsPerPage)
      if (!current) return
      setLogs(page.logs)
      setTotalRows(page.totalRows)
      setProblem(page.problem)
      setLoading(false)
    }

    return () => {
      current = false
      clearTimeout(handler)
    }
  }, [filterKey, currentPage, rowsPerPage])

  const displayLogs = logs.map(formatDbaLog)
  const totalPages  = Math.max(1, Math.ceil(totalRows / rowsPerPage))
  const isEmpty     = displayLogs.length === 0 && problem === ''
  const emptyText   = loading ? 'Loading...' : 'No history found'

  return (
    <div className='space-y-2'>
      <MyHelp items={HELP_ITEMS} title='History Help' label='Help' />
      {problem && <p className='text-xs text-red-700'>{problem}</p>}
      <div className='border rounded bg-white w-fit'>
        <table className='text-xs'>
          <thead className='sticky top-0'>
            <tr>
              <th className={FILTER_CELL}>
                <MyInputNumeric
                  id='filter_group'
                  name='filter_group'
                  aria-label='Filter by group'
                  integerOnly
                  overrideClass='w-16 h-6 md:h-6 text-xs text-right'
                  value={filter_group}
                  onChange={v => { setFilter_group(v ?? ''); setCurrentPage(1) }}
                />
              </th>
              <th className={FILTER_CELL} colSpan={2} />
              <th className={FILTER_CELL}>
                <MyInput id='filter_group_name' name='filter_group_name' aria-label='Filter by group name' type='text' overrideClass={FILTER_INPUT} value={filter_group_name} onChange={e => { setFilter_group_name(e.target.value); setCurrentPage(1) }} />
              </th>
              <th className={FILTER_CELL} />
              <th className={FILTER_CELL}>
                <MyInput id='filter_source' name='filter_source' aria-label='Filter by source' type='text' overrideClass={FILTER_INPUT} value={filter_source} onChange={e => { setFilter_source(e.target.value); setCurrentPage(1) }} />
              </th>
              <th className={FILTER_CELL}>
                <MyInput id='filter_target' name='filter_target' aria-label='Filter by target' type='text' overrideClass={FILTER_INPUT} value={filter_target} onChange={e => { setFilter_target(e.target.value); setCurrentPage(1) }} />
              </th>
              <th className={FILTER_CELL}>
                <MyInput id='filter_table' name='filter_table' aria-label='Filter by table' type='text' overrideClass={FILTER_INPUT} value={filter_table} onChange={e => { setFilter_table(e.target.value); setCurrentPage(1) }} />
              </th>
              <th className={FILTER_CELL} colSpan={3} />
            </tr>
            <tr>
              <th className={HEADING_NUM}>Group</th>
              <th className={HEADING}>Date</th>
              <th className={HEADING}>Time</th>
              <th className={HEADING}>Group name</th>
              <th className={HEADING}>Action</th>
              <th className={HEADING}>Source</th>
              <th className={HEADING}>Target</th>
              <th className={HEADING}>Table</th>
              <th className={HEADING_NUM}>Rows</th>
              <th className={HEADING_NUM}>Took</th>
              <th className={HEADING}>Error</th>
            </tr>
          </thead>
          <tbody>
            {displayLogs.map(log => (
              <tr key={log.dba_dbaid} className='border-b border-gray-100 align-top'>
                <td className='px-2 py-1 text-right tabular-nums text-gray-500'>{log.dba_group}</td>
                <td className='px-2 py-1 whitespace-nowrap'>{log.date}</td>
                <td className='px-2 py-1 tabular-nums'>{log.time}</td>
                <td className='px-2 py-1 whitespace-nowrap'>{log.dba_group_name}</td>
                <td className='px-2 py-1'><span className={log.actionClass}>{log.dba_action}</span></td>
                <td className='px-2 py-1 whitespace-nowrap'>{log.dba_source}</td>
                <td className='px-2 py-1 whitespace-nowrap'>{log.dba_target}</td>
                <td className='px-2 py-1 font-mono'>{log.dba_table}</td>
                <td className='px-2 py-1 text-right tabular-nums'>{log.recs}</td>
                <td className='px-2 py-1 text-right tabular-nums whitespace-nowrap'>{log.duration}</td>
                <td className='px-2 py-1 max-w-xl font-mono text-red-700 whitespace-pre-wrap break-words'>{log.dba_error}</td>
              </tr>
            ))}
            {isEmpty && (
              <tr>
                <td colSpan={11} className='px-2 py-2 text-gray-500'>{emptyText}</td>
              </tr>
            )}
          </tbody>
        </table>
        <MyPaginationFooter
          totalPages={totalPages}
          statecurrentPage={currentPage}
          setStateCurrentPage={setCurrentPage}
          rowsPerPage={rowsPerPage}
          setRowsPerPage={v => { setRowsPerPage(v); setCurrentPage(1) }}
          totalRows={totalRows}
        />
      </div>
    </div>
  )

  //----------------------------------------------------------------------------------------------
  //  buildFilters — the filled-in filter boxes as database filters
  //  Returns: one Filter per box that is not empty
  //----------------------------------------------------------------------------------------------
  function buildFilters(): Filter[] {
    const allFilters: Filter[] = [
      { column: 'dba_group',      value: filter_group,      operator: '=' },
      { column: 'dba_group_name', value: filter_group_name, operator: 'LIKE' },
      { column: 'dba_source',     value: filter_source,     operator: 'LIKE' },
      { column: 'dba_target',     value: filter_target,     operator: 'LIKE' },
      { column: 'dba_table',      value: filter_table,      operator: 'LIKE' },
    ]
    const filters = allFilters.filter(filter => filter.value !== '')
    return filters
  }
}

//----------------------------------------------------------------------------------------------
//  fetchHistoryPage — one page of tdba_log, newest first, and how many rows match in all
//  Params:  filters — from buildFilters; limit, offset — the page
//  Returns: logs — the rows; totalRows — all matching rows; problem — why the read failed, or ''
//----------------------------------------------------------------------------------------------
async function fetchHistoryPage(filters: Filter[], limit: number, offset: number): Promise<{ logs: DbaLog[]; totalRows: number; problem: string }> {
  const [rowsResult, totalResult] = await Promise.all([
    fetchFiltered({ caller: CALLER, table: TABLE, filters, orderBy: 'dba_dbaid DESC', limit, offset, skipCache: true }),
    fetchTotalRows({ caller: CALLER, table: TABLE, filters, skipCache: true }),
  ])
  const error   = rowsResult.error ?? totalResult.error
  const problem = error ? `The history (tdba_log) could not be read: ${error}` : ''
  const page    = { logs: rowsResult.data as DbaLog[], totalRows: totalResult.data, problem }
  return page
}
