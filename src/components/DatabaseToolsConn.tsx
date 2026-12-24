'use client'

import { useState, useEffect } from 'react'
import { MyTab } from 'rs7-shared/MyTab'
import CopyTableConn from './CopyTableConn'
import BridgeTrackerPromoteConn from './BridgeTrackerPromoteConn'
import SchemaSyncConn from './SchemaSyncConn'
import BackupConn from './BackupConn'
import CreateSQLConn from './CreateSQLConn'
import HistoryConn from './HistoryConn'
import LoggingConn from './LoggingConn'
import type { ConnectionEntry } from '@/src/types/connections'

type Tab = 'backup' | 'copy' | 'promote' | 'schema' | 'createsql' | 'history' | 'logging'

const TABS: { id: Tab; label: string }[] = [
  { id: 'createsql', label: 'Create SQL' },
  { id: 'schema',    label: 'Schema Sync' },
  { id: 'copy',      label: 'Copy Tables' },
  { id: 'promote',   label: 'Bridge Tracker → Prod' },
  { id: 'backup',    label: 'Backup' },
  { id: 'history',   label: 'History' },
  { id: 'logging',   label: 'Logging' },
]

//----------------------------------------------------------------------------------------------
//  DatabaseToolsConn — tab container; one component per entry in TABS
//  Receives flattened ConnectionEntry[] from the server page (read from connections.json).
//----------------------------------------------------------------------------------------------
export default function DatabaseToolsConn({ connections }: { connections: ConnectionEntry[] }) {
  const [activeTab, setActiveTab]   = useState<Tab>('createsql')
  const [loggingKey, setLoggingKey] = useState(0)
  const [historyKey, setHistoryKey] = useState(0)

  //----------------------------------------------------------------------------------------------
  //  Force LoggingConn and HistoryConn to remount on every visit to their tab, since tabs stay mounted
  //  (just hidden) when switching — otherwise their fetch would not re-run and new rows would be missing.
  //----------------------------------------------------------------------------------------------
  useEffect(() => {
    if (activeTab === 'logging') setLoggingKey(k => k + 1)
    if (activeTab === 'history') setHistoryKey(k => k + 1)
  }, [activeTab])

  if (connections.length === 0) {
    return (
      <div className='p-4 border border-red-300 rounded bg-red-50 text-xs text-red-700'>
        No connections found. Edit <code>connections.json</code> in the project root and restart the dev server.
      </div>
    )
  }

  return (
    <div className='flex flex-col w-full'>
      <div className='flex border-b border-gray-300 shrink-0'>
        {TABS.map(tab => (
          <MyTab
            key={tab.id}
            active={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            underlineActiveClass='px-4 py-2 text-xs font-medium border-b-2 border-blue-600 text-blue-700 bg-white'
            underlineInactiveClass='px-4 py-2 text-xs font-medium border-b-2 border-transparent text-gray-500 hover:text-gray-700'
          >
            {tab.label}
          </MyTab>
        ))}
      </div>

      <div className='pt-3'>
        <div className={activeTab === 'backup'    ? '' : 'hidden'}><BackupConn     connections={connections} /></div>
        <div className={activeTab === 'copy'      ? '' : 'hidden'}><CopyTableConn  connections={connections} /></div>
        <div className={activeTab === 'promote'   ? '' : 'hidden'}><BridgeTrackerPromoteConn connections={connections} /></div>
        <div className={activeTab === 'schema'    ? '' : 'hidden'}><SchemaSyncConn connections={connections} /></div>
        <div className={activeTab === 'createsql' ? '' : 'hidden'}><CreateSQLConn  connections={connections} /></div>
        <div className={activeTab === 'history'   ? '' : 'hidden'}><HistoryConn key={historyKey} /></div>
        <div className={activeTab === 'logging'   ? '' : 'hidden'}><LoggingConn key={loggingKey} /></div>
      </div>
    </div>
  )
}
