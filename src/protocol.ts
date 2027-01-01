// What the plugin and Media Cabinet say to each other. See
// docs/plugin-protocol.md and docs/http-api.md.

export interface EpisodeNumber {
  style: string
  /** Null in an order without seasons. */
  season?: number | null
  number?: number | null
}

export interface Item {
  item_id: number
  kind: string
  title: string
  airs_at?: number | null
  series_id?: number | null
  series_title?: string | null
  number?: EpisodeNumber | null
  external_ids: [string, string][]
  best_height?: number | null
  cutoff_height?: number | null
}

export interface Episode {
  item_id: number
  title: string
  number?: EpisodeNumber | null
  airs_at?: number | null
  best_height?: number | null
}

/** With every episode it has, out or not. */
export interface Series {
  series_id: number
  title: string
  external_ids: [string, string][]
  cutoff_height?: number | null
  episodes: Episode[]
}

/** The episodes a result has, as its name says it. */
export interface Covers {
  seasons?: number[]
  series?: boolean
  episodes?: number[]
}

/** `episodes` is what to get from a pack. `item` is there when Find was on one. */
export interface FetcherPick {
  item?: Item | null
  result_id: string
  /** Without `episodes`, when the item has a file. */
  replace?: boolean | null
  series_id?: number | null
  episodes?: { item_id: number; replace?: boolean }[]
}

export interface FetcherResult {
  id: string
  title: string
  size?: number
  height?: number
  note?: string
  url?: string
  covers?: Covers
}

export type SettingValues = Record<string, unknown>

/** The answer to `hello`, and sent again when settings change. */
export interface PluginState {
  protocol: number
  server_version: string
  source: string
  settings: SettingValues
}

export interface Report {
  state: 'queued' | 'active' | 'importing' | 'complete' | 'failed'
  message?: string
  detail?: { progress: number }
  expires_in_seconds?: number
  /** The same for all episodes of one pick. */
  group?: { id: string; title: string }
}

export const GONE = 1
export const NOT_SET_UP = 2
export const UNREACHABLE = 3
export const OTHER = -32000

/** An error the admin gets to read, after "The plugin says: ". */
export class PluginError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}
