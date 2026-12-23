//==============================================================================================
//  1) DESCRIPTION
//    constants — the single place for every tunable value in rs7-dbadmin.
//
//  2) NOTES
//    BRIDGE_TRACKER_PROMOTE_* drive the "Bridge Tracker → Prod" tab (BridgeTrackerPromoteConn).
//    The keys are connections.json keys ("<project>.<env>"); the URLs themselves stay in
//    connections.json and are never written here. The dba_* values are what the copy writes to
//    the tdba_log history table.
//==============================================================================================

//
//  Bridge Tracker → Prod: the fixed copy direction. Local is the full source of truth;
//  prod is replaced from it. Swapping these is not supported by the tab.
//
export const BRIDGE_TRACKER_PROMOTE_SOURCE_KEY = 'rs7-bridge-tracker.local'
export const BRIDGE_TRACKER_PROMOTE_TARGET_KEY = 'rs7-bridge-tracker.production'

//
//  Bridge Tracker → Prod: tables replaced on prod, copied in this order.
//  Not copied: ts0_scraped, ts1_sessions, ts2_results (staging) and xlg_logging (logs).
//
export const BRIDGE_TRACKER_PROMOTE_TABLES: string[] = [
  'tpl_players',
  'tse_sessions',
  'tre_results',
  'tpa_partners',
  'ta1_player_stats',
  'ta2_partner_stats',
  'tcl_clubs',
  'tgr_grades',
  'trk_ranks',
  'tet_event_types',
  'tpip_pipelinelog',
]

//
//  Bridge Tracker → Prod: dba_group_name of every tdba_log row that button writes
//
export const BRIDGE_TRACKER_PROMOTE_GROUP_NAME = 'Bridge Tracker → Prod'

//
//  Copy Tables tab: dba_group_name of every tdba_log row its Duplicate button writes
//
export const DUPLICATE_GROUP_NAME = 'Duplicate'

//
//  Duplicating tables: how often the page and the rows-loaded count refresh
//
export const DUPLICATE_POLL_MS = 1000

//
//  Duplicating tables: the dba_action texts written to tdba_log. A group whose last row is
//  neither COMPLETED nor STOPPED (followed by "at <table>") did not finish.
//
export const DUPLICATE_ACTIONS = {
  STARTED:         'Process started',
  EXPORTED:        'Exported from source',
  EXPORT_FAILED:   'Export from source failed',
  DROPPED:         'Dropped on target',
  DROP_FAILED:     'Drop on target failed',
  LOADED:          'Created and loaded to target',
  LOAD_FAILED:     'Create and load to target failed',
  INDEXED:         'Indexes created',
  INDEXES_FAILED:  'Creating indexes failed',
  SEQUENCE:        'Sequence reset',
  SEQUENCE_FAILED: 'Sequence reset failed',
  CHECKED:         'Rows and indexes checked',
  CHECK_FAILED:    'Rows and indexes check failed',
  COMPLETED:       'Process completed',
  STOPPED:         'Process stopped',
}
