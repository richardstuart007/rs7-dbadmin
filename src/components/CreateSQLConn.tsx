'use client'

import { useState } from 'react'
import { MyButton } from 'rs7-shared/MyButton'
import { MyHelp } from 'rs7-shared/MyHelp'
import type { HelpItem } from 'rs7-shared/MyHelp'
import { MyTab } from 'rs7-shared/MyTab'
import { generateCreateSQLFromUrl } from '@/src/actions/schemaSyncActions'
import type { TableDDL } from '@/src/actions/schemaSyncActions'
import ConnectionPicker from './ConnectionPicker'
import type { ConnectionEntry } from '@/src/types/connections'

const HELP_ITEMS: HelpItem[] = [
  {
    heading: 'Create SQL',
    body: 'Runs pg_dump --schema-only against the selected database and returns full CREATE TABLE + index DDL per table. Use this to recreate a schema from scratch or as the authoritative DDL for new tables.',
  },
  {
    heading: 'Select a table',
    body: 'Click a table name on the left to see its CREATE TABLE statement and associated indexes on the right.',
  },
]

//
//  Table picker row styling — MyTab pill classes set to the picker's own row look
//  (same classes the former raw <button> rows used). text-left / border-b live in the pill
//  classes, not ROW_LAYOUT_CLASS, because myMergeClasses would let them replace the
//  text colour / border colour classes.
//
const ROW_LAYOUT_CLASS         = 'w-full truncate hover:bg-blue-50'
const ALL_ROW_ACTIVE_CLASS     = 'text-left px-2 py-1 text-xs font-semibold border-b border-gray-200 bg-blue-100 text-blue-800'
const ALL_ROW_INACTIVE_CLASS   = 'text-left px-2 py-1 text-xs font-semibold border-b border-gray-200 text-gray-500'
const TABLE_ROW_ACTIVE_CLASS   = 'text-left px-2 py-1 text-xs font-mono border-b border-gray-100 bg-blue-100 font-semibold text-blue-800'
const TABLE_ROW_INACTIVE_CLASS = 'text-left px-2 py-1 text-xs font-mono border-b border-gray-100 text-gray-700'

//----------------------------------------------------------------------------------------------
//  CreateSQLConn — generate CREATE TABLE DDL from a database selected via ConnectionPicker
//  Calls generateCreateSQLFromUrl server action (runs pg_dump --schema-only).
//----------------------------------------------------------------------------------------------
export default function CreateSQLConn({ connections }: { connections: ConnectionEntry[] }) {
  const firstKey = connections[0]?.key ?? ''

  const [sourceKey, setSourceKey]           = useState(firstKey)
  const [tableDDLs, setTableDDLs]           = useState<TableDDL[]>([])
  const [selectedTable, setSelectedTable]   = useState('')
  const [message, setMessage]               = useState('')
  const [running, setRunning]               = useState(false)

  const sourceConn = connections.find(c => c.key === sourceKey)

  //----------------------------------------------------------------------------------------------
  //  handleGenerate — runs pg_dump --schema-only via server action and parses DDL by table
  //----------------------------------------------------------------------------------------------
  async function handleGenerate() {
    if (!sourceConn?.url) return
    setRunning(true)
    setTableDDLs([])
    setSelectedTable('')
    setMessage('Generating CREATE SQL...')
    try {
      const ddls = await generateCreateSQLFromUrl(sourceConn.url, 'CreateSQLConn', sourceConn.label)
      setTableDDLs(ddls)
      setSelectedTable(ddls[0]?.table_name ?? '')
      setMessage(`${ddls.length} table${ddls.length !== 1 ? 's' : ''}`)
    } catch (error) {
      setMessage(`Error: ${(error as Error).message}`)
    } finally {
      setRunning(false)
    }
  }

  const isAllSelected = selectedTable === '__all__'
  const tableRows     = tableDDLs.map(t => ({ table_name: t.table_name, isSelected: selectedTable === t.table_name }))

  return (
    <div className='space-y-4'>
      <div className='flex items-center gap-2'>
        <MyHelp items={HELP_ITEMS} title='Create SQL Help' label='Help' />
      </div>

      <ConnectionPicker
        label='Source'
        connections={connections}
        value={sourceKey}
        onChange={v => { setSourceKey(v); setTableDDLs([]); setSelectedTable(''); setMessage('') }}
      />

      <div className='ml-20'>
        <MyButton
          onClick={handleGenerate}
          overrideClass='h-6 px-2 py-2'
          disabled={!sourceKey || running}
        >
          Generate
        </MyButton>
      </div>

      {message && (
        <p className={`text-xs ${message.startsWith('Error') ? 'text-red-700' : 'text-gray-600'}`}>
          {message}
        </p>
      )}

      {tableDDLs.length > 0 && (
        <div className='flex gap-2 border rounded bg-white' style={{ minHeight: '300px' }}>
          <div className='w-48 shrink-0 border-r overflow-y-auto'>
            <MyTab
              variant='pill'
              active={isAllSelected}
              onClick={() => setSelectedTable('__all__')}
              pillActiveClass={ALL_ROW_ACTIVE_CLASS}
              pillInactiveClass={ALL_ROW_INACTIVE_CLASS}
              overrideClass={ROW_LAYOUT_CLASS}
            >
              All Tables
            </MyTab>
            {tableRows.map(t => (
              <MyTab
                key={t.table_name}
                variant='pill'
                active={t.isSelected}
                onClick={() => setSelectedTable(t.table_name)}
                pillActiveClass={TABLE_ROW_ACTIVE_CLASS}
                pillInactiveClass={TABLE_ROW_INACTIVE_CLASS}
                overrideClass={ROW_LAYOUT_CLASS}
              >
                {t.table_name}
              </MyTab>
            ))}
          </div>
          <div className='flex-1 p-2 overflow-auto'>
            {selectedTable && (
              <pre className='text-xs font-mono whitespace-pre-wrap text-gray-800'>
                {selectedTable === '__all__'
                  ? tableDDLs.map(t => `-- ${t.table_name}\n${t.sql}`).join('\n\n')
                  : tableDDLs.find(t => t.table_name === selectedTable)?.sql ?? ''}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
