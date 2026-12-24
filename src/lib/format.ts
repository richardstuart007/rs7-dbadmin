//==============================================================================================
//  1) DESCRIPTION
//    formatCount — thousands-separated count, or '—' when there is no value
//
//    Parameters:
//      n — the count, or null
//
//    Returns:
//      the display text
//
//  2) NOTES
//    This file also holds formatDuration. Used by the duplicate progress table and, through
//    formatDbaLog, by its step log and the History tab.
//==============================================================================================

export function formatCount(n: number | null): string {
  const text = n !== null ? n.toLocaleString() : '—'
  return text
}

//----------------------------------------------------------------------------------
//  formatDuration — a duration as '<1s', '12s', '3m 5s' or '1h 2m 5s'
//  Params:  duration_ms — milliseconds
//  Returns: the display text
//----------------------------------------------------------------------------------
export function formatDuration(duration_ms: number): string {
  if (duration_ms < 1000) return '<1s'
  const totalSeconds = Math.round(duration_ms / 1000)
  const hours        = Math.floor(totalSeconds / 3600)
  const minutes      = Math.floor((totalSeconds % 3600) / 60)
  const seconds      = totalSeconds % 60
  const hoursText    = hours > 0 ? `${hours}h ` : ''
  const minutesText  = totalSeconds >= 60 ? `${minutes}m ` : ''
  const text         = `${hoursText}${minutesText}${seconds}s`
  return text
}
