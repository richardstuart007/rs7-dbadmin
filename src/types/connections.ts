export type Connection = {
  url: string
  label: string
  colour?: string
  location?: string
}

export type ConnectionsFile = Record<string, Record<string, Connection>>

// Flattened for component use — key = "rs7-chess.local", "rs7-chess.production", etc.
export type ConnectionEntry = {
  key:        string
  projectKey: string
  label:      string
  url:        string
  colour?:    string
  location?:  string
}
