//==============================================================================================
//  1) DESCRIPTION
//    constants — the single place for every tunable value in rs7-dbadmin.
//
//  2) NOTES
//    BRIDGE_TRACKER_PROMOTE_* drive the "Bridge Tracker → Prod" tab (BridgeTrackerPromoteConn).
//    The keys are connections.json keys ("<project>.<env>"); the URLs themselves stay in
//    connections.json and are never written here.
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
