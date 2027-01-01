// Find: asks every indexer at once, and keeps what's found for a pick. Packs are
// looked for along with single episodes.

import { randomUUID } from 'node:crypto'
import { debug, log, messageOf, redact } from './log.ts'
import {
  coveredBy,
  type Has,
  heightIn,
  matchMovie,
  matchSeries,
  nameOf,
  type Rejection,
} from './match.ts'
import { NOT_SET_UP, OTHER, PluginError, UNREACHABLE } from './protocol.ts'
import type { Covers, FetcherResult, Item, Series } from './protocol.ts'
import * as prowlarr from './prowlarr.ts'
import type { Query, Release, Service } from './prowlarr.ts'

/** The server waits 30 seconds. */
const LIMIT = 25_000
const KEEP = 24 * 3600_000
/** What the server shows. */
const MOST = 200

const MOVIES = 2000
const TV = 5000

/** Indexers' own searches trip over these. */
const searchable = (title: string) =>
  title
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}.-]+/gu, ' ')
    .trim()

/** Seasons and single episodes to ask for, as Prowlarr spaces its requests out. */
const MOST_SEASONS = 5
const MOST_EPISODES = 3

const pad = (n: number) => String(n).padStart(2, '0')

export function queryFor(item: Item): Query {
  if (item.kind === 'movie') {
    const year = item.airs_at == null ? '' : ` ${new Date(item.airs_at * 1000).getUTCFullYear()}`
    return { type: 'movie', query: searchable(item.title) + year, category: MOVIES }
  }
  const { season, number } = item.number ?? {}
  if (!item.series_title || number == null) {
    throw new PluginError(OTHER, 'This episode has no number to search for.')
  }
  const series = searchable(item.series_title)
  if (season == null) {
    return { type: 'search', query: `${series} ${pad(number)}`, category: TV }
  }
  if (season === 0) {
    // Prowlarr leaves season 0 out of a search by season.
    return { type: 'search', query: `${series} S00E${pad(number)}`, category: TV }
  }
  // Prowlarr takes these out, and asks each indexer the way it understands.
  return {
    type: 'tvsearch',
    query: `${series} {season:${season}}{episode:${number}}`,
    category: TV,
  }
}

/** For whole seasons, and for packs of several. */
function seasonQuery(title: string, season: number): Query {
  const series = searchable(title)
  return season === 0
    ? { type: 'search', query: `${series} S00`, category: TV }
    : { type: 'tvsearch', query: `${series} {season:${season}}`, category: TV }
}

/** An episode by itself, and its season. */
function queriesFor(item: Item): Query[] {
  const season = item.kind === 'movie' ? null : item.number?.season
  return [
    queryFor(item),
    ...(season == null ? [] : [seasonQuery(item.series_title ?? '', season)]),
  ]
}

/**
 * Season by season, those with the most to find first, then the series as a
 * whole, and only a few episodes by themselves.
 */
export function seriesQueries(series: Series, find: number[]): Query[] {
  const wanted = series.episodes.filter((e) => find.includes(e.item_id))
  const counts = new Map<number, number>()
  for (const { number } of wanted) {
    if (number?.season != null) {
      counts.set(number.season, (counts.get(number.season) ?? 0) + 1)
    }
  }
  const seasons = [...counts].toSorted((a, b) => b[1] - a[1] || b[0] - a[0]).map(([s]) => s)
  const episodes = wanted.length > MOST_EPISODES ? [] : wanted.filter((e) => e.number?.number != null)
  return [
    ...seasons.slice(0, MOST_SEASONS).map((season) => seasonQuery(series.title, season)),
    { type: 'search', query: searchable(series.title), category: TV },
    ...episodes.map((e) => queryFor(itemOf(series, e.item_id))),
  ]
}

/** An episode of a series, as the server tells about one by itself. */
export function itemOf(series: Series, id: number): Item {
  const episode = series.episodes.find((e) => e.item_id === id)
  if (!episode) {
    throw new PluginError(OTHER, `${series.title} has no such episode any more. Search again.`)
  }
  return {
    ...episode,
    kind: 'episode',
    series_id: series.series_id,
    series_title: series.title,
    external_ids: series.external_ids,
    cutoff_height: series.cutoff_height ?? null,
  }
}

/** When the server doesn't send the series along: one with only this episode. */
const seriesOf = (item: Item): Series => ({
  series_id: item.series_id ?? 0,
  title: item.series_title ?? '',
  external_ids: item.external_ids,
  cutoff_height: item.cutoff_height ?? null,
  episodes: [item],
})

interface Found {
  release: Release
  indexers: Set<string>
  country?: string | undefined
  pack: { covers: Covers; has: Has } | null
  /** How many of the episodes that were asked for it has, and how many others. */
  asked: number
  others: number
}

/** A release as it was found, for when it's picked. */
export interface Kept {
  release: Release
  series: Series | null
  /** What it says it has, such as `Season 2`. Null for a single episode or a movie. */
  pack: string | null
}

export class Searches {
  readonly #kept = new Map<string, Kept & { owner: string; until: number }>()
  readonly #limit: number

  constructor(limit = LIMIT) {
    this.#limit = limit
  }

  /** A result from before, if it's still known, for the item or series it was found for. */
  get(id: string, of: { itemId: number } | { seriesId: number }): Kept | null {
    const kept = this.#kept.get(id)
    return kept && kept.owner === ownerOf(of) && kept.until > Date.now() ? kept : null
  }

  async search(at: Service, item: Item, series?: Series | null): Promise<FetcherResult[]> {
    const releases = await this.#ask(at, queriesFor(item))
    if (item.kind === 'movie') {
      const found = sift(item.title, releases, (release) => {
        const ids = { tmdb: release.tmdbId, tvdb: release.tvdbId, imdb: release.imdbId }
        const result = matchMovie(release.title, item, ids as Parameters<typeof matchMovie>[2])
        return result.ok ? { pack: null, asked: 1, others: 0 } : result.why
      })
      return this.#keep(at, found, item.cutoff_height, { itemId: item.item_id }, null)
    }
    const all = series ?? seriesOf(item)
    const name = `${all.title}: ${item.title}`
    const found = sift(name, releases, (release) => read(release, all, [item.item_id], true))
    return this.#keep(at, found, item.cutoff_height, { itemId: item.item_id }, all)
  }

  async searchSeries(at: Service, series: Series, find: number[]): Promise<FetcherResult[]> {
    const releases = await this.#ask(at, seriesQueries(series, find))
    const name = `${series.title}, ${find.length} episodes`
    const found = sift(name, releases, (release) => read(release, series, find, false))
    return this.#keep(at, found, series.cutoff_height, { seriesId: series.series_id }, series)
  }

  #keep(
    at: Service,
    found: Found[],
    cutoff: number | null | undefined,
    of: { itemId: number } | { seriesId: number },
    series: Series | null,
  ): FetcherResult[] {
    const now = Date.now()
    for (const [id, { until }] of this.#kept) {
      if (until <= now) {
        this.#kept.delete(id)
      }
    }
    return order(found, cutoff ?? null)
      .slice(0, MOST)
      .map((f) => {
        const id = randomUUID()
        const pack = f.pack && !isOne(f.pack.has) ? nameOf(f.pack.has) : null
        const until = now + KEEP
        this.#kept.set(id, { owner: ownerOf(of), release: f.release, series, pack, until })
        return toResult(id, f, at)
      })
  }

  /**
   * Each indexer gets the queries one after the other, so that those most worth
   * asking are done when time runs out.
   */
  async #ask(at: Service, queries: Query[]): Promise<Release[]> {
    const stop = AbortSignal.timeout(this.#limit)
    const indexers = await prowlarr.torrentIndexers(at, stop)
    if (indexers.length === 0) {
      throw new PluginError(NOT_SET_UP, 'Prowlarr has no torrent indexers that are turned on.')
    }
    const answers = await Promise.all(
      indexers.map(async (indexer) => {
        const found: Release[][] = []
        for (const query of queries) {
          try {
            found.push(await prowlarr.search(at, indexer, query, stop))
          } catch (e) {
            const why = stop.aborted ? 'too slow' : messageOf(e)
            log(`${indexer.name}: ${why}, after ${found.length} of ${queries.length} searches`)
            break
          }
        }
        return found
      }),
    )
    if (answers.every((a) => a.length === 0)) {
      throw new PluginError(
        UNREACHABLE,
        stop.aborted ? 'No indexer answered in time.' : 'None of the indexers could be searched.',
      )
    }
    return answers.flat(2)
  }
}

const ownerOf = (of: { itemId: number } | { seriesId: number }) =>
  'itemId' in of ? `item:${of.itemId}` : `series:${of.seriesId}`

const isOne = (has: Has) => 'numbers' in has && has.numbers.length === 1

type Read = Pick<Found, 'pack' | 'asked' | 'others' | 'country'>

/** What a release has of the episodes to `find`, or why it's left out. */
function read(release: Release, series: Series, find: number[], isSingle: boolean): Read | Rejection {
  const result = matchSeries(release.title, series)
  if (!result.ok) {
    return result.why
  }
  const { covers, has, country } = result
  const all = coveredBy(covers, series)
  const asked = all.filter((id) => find.includes(id)).length
  if (asked === 0) {
    return 'episode'
  }
  // The episode Find was on needs no `covers`; for a series each result does.
  const isOnly = isSingle && isOne(has)
  return { pack: isOnly ? null : { covers, has }, asked, others: all.length - asked, country }
}

/** Keeps those that `read` makes something of, each torrent once. */
function sift(
  name: string,
  releases: Release[],
  read: (release: Release) => Read | Rejection,
): Found[] {
  const found = new Map<string, Found>()
  const dropped = new Map<Rejection, Set<string>>()
  for (const release of releases) {
    const result = read(release)
    if (typeof result === 'string') {
      const titles = dropped.get(result) ?? new Set()
      dropped.set(result, titles)
      if (!titles.has(release.title)) {
        titles.add(release.title)
        // These are worth learning from; the rest are what loose searches give.
        const say = result === 'unreadable' ? log : debug
        say(`left out (${result}): ${release.title}`)
      }
      continue
    }
    const key = release.infoHash?.toLowerCase() || `${release.indexer} ${release.title}`
    const same = found.get(key)
    if (same) {
      same.indexers.add(release.indexer)
      if ((release.seeders ?? 0) > (same.release.seeders ?? 0)) {
        same.release = release
      }
    } else {
      found.set(key, { ...result, release, indexers: new Set([release.indexer]) })
    }
  }
  const why = [...dropped].map(([reason, titles]) => `${titles.size} ${reason}`)
  log(`${name}: ${found.size} found${why.length > 0 ? `, left out: ${why.join(', ')}` : ''}`)
  return [...found.values()]
}

/**
 * Best first: has seeders, surely the right series, has the most of what was asked
 * for, no pack when it's for one episode, near the wanted height, little else in it,
 * most seeders.
 */
function order(found: Found[], cutoff: number | null): Found[] {
  const rank = ({ release, country, pack, asked, others }: Found) => {
    const height = heightIn(release.title)
    const off = height === undefined ? 10 : Math.abs(Math.log2(height / (cutoff ?? 2160)))
    const seeders = release.seeders ?? 1
    return [seeders > 0 ? 0 : 1, country ? 1 : 0, -asked, pack ? 1 : 0, off, others, -seeders] as const
  }
  return found
    .map((f) => ({ f, by: rank(f) }))
    .toSorted((a, b) => {
      const at = a.by.findIndex((value, i) => value !== b.by[i])
      return at < 0 ? 0 : a.by[at]! - b.by[at]!
    })
    .map(({ f }) => f)
}

function toResult(id: string, { release, indexers, country, pack }: Found, at: Service): FetcherResult {
  const { seeders, publishDate, infoUrl } = release
  const age = publishDate ? (Date.now() - Date.parse(publishDate)) / 86400_000 : NaN
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
  const note = [
    [...indexers].join(', '),
    seeders == null ? null : seeders === 0 ? 'no seeds' : count(seeders, 'seed'),
    Number.isNaN(age) ? null : age < 1 ? 'today' : `${count(Math.floor(age), 'day')} old`,
    country ? `${country} version` : null,
  ]
  const result: FetcherResult = {
    id,
    title: redact(release.title),
    note: redact(note.filter(Boolean).join(' · ')),
  }
  // One value of the wrong type and the server refuses the whole answer.
  if (Number.isFinite(release.size) && release.size > 0) {
    result.size = Math.round(release.size)
  }
  const height = heightIn(release.title)
  if (height) {
    result.height = height
  }
  if (infoUrl && isPublic(infoUrl, at)) {
    result.url = infoUrl
  }
  if (pack) {
    result.covers = pack.covers
  }
  return result
}

/** Whether a page's address can be shown: it reaches the admin's browser. */
function isPublic(url: string, { key }: Service) {
  return /^https?:\/\//i.test(url) && !url.includes(key) && redact(url) === url
}
