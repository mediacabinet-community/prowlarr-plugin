// Decides whether a release is what was asked for, from its name.
//
// It doesn't work out what a name says in general: it knows the title to
// expect, and checks that the name starts with it and goes on with the right
// year, or an episode, season or several. Strict, as a wrong import is worse
// than none.

import type { Covers, Item, Series } from './protocol.ts'

export type Rejection =
  /** Another title. */
  | 'title'
  | 'year'
  | 'episode'
  /** The right title, followed by something it can't make sense of. */
  | 'unreadable'

type No = { ok: false; why: Rejection }
export type Match = { ok: true } | No
/** The country is there when it may be another country's series. */
export type SeriesMatch = { ok: true; country?: string; has: Has; covers: Covers } | No

const no = (why: Rejection): No => ({ ok: false, why })

/** Which episodes a name says it has. */
export type Has =
  /** The season is null for an order without seasons. */
  { season: number | null; numbers: number[] } | { seasons: number[] } | { series: true }

// ── Reading ─────────────────────────────────────────────────────────────────

/**
 * Lower case, without accents, and everything but letters and digits as one
 * space. Dashes stay, as "S01-03" isn't "S01 - 03": `~` for one between two
 * words, `-` for one with space around it.
 */
export const plain = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/(?<=[\p{L}\p{N}])[-–—~](?=[\p{L}\p{N}])/gu, '\x01')
    .replace(/[-–—~]/g, '\x02')
    .replace(/[^\p{L}\p{N}\x01\x02]+/gu, ' ')
    .replaceAll('\x01', ' ~ ')
    .replaceAll('\x02', ' - ')
    .replace(/ +/g, ' ')
    .trim()

const isDash = (word: string) => word === '~' || word === '-'
const noDash = (text: string) => text.replace(/^(?:[~-] )+/, '')

/** A group or a site in front of the title. */
const PREFIX = /^\s*(?:\[[^\]]*\]|www\.\S+\s+-)\s*/i

/**
 * What follows the title, or null if the name doesn't start with it. Where
 * words are split doesn't matter: "S.H.I.E.L.D." is "SHIELD".
 */
export function afterTitle(name: string, title: string): string | null {
  const target = plain(title).replace(/[ ~-]/g, '')
  const words = plain(name.replace(PREFIX, '')).split(' ')
  let read = ''
  for (const [i, word] of words.entries()) {
    if (isDash(word)) {
      continue
    }
    read += word
    if (target !== '' && read === target) {
      return noDash(words.slice(i + 1).join(' '))
    }
    if (!target.startsWith(read)) {
      return null
    }
  }
  return null
}

/** Season, first episode, and what comes after for a name with several. */
const NUMBERED = [
  /\bs(\d{1,4}) ?(?:[~-] )?e(\d{1,4})((?: ?(?:[~-] )?(?:s\1 ?)?e\d{1,4}| ~ \d{1,4})*)(?:v\d)?\b/,
  /\b(\d{1,2})x(\d{2,3})((?:x\d{2,3}| [~-] \1x\d{2,3}| ~ \d{2,3})*)\b/,
  /\bseason (\d{1,4}) (?:[~-] )?episodes? (\d{1,4})((?: (?:~|to) \d{1,4})?)\b/,
]

/** From one number to another; null if it goes down, which is something else. */
function range(from: number, to: number): number[] | null {
  return to > from && to - from < 2000
    ? Array.from({ length: to - from + 1 }, (_, i) => from + i)
    : null
}

/** The first episode numbers in a name that `plain` has been over. */
export function numbersIn(
  text: string,
  onlyAtStart = false,
): { season: number; numbers: number[] } | null {
  const [found] = NUMBERED.map((pattern) => pattern.exec(text))
    .filter((m) => m !== null)
    .toSorted((a, b) => a.index - b.index)
  if (!found || (onlyAtStart && found.index > 0)) {
    return null
  }
  const first = Number(found[2])
  const more = [...found[3]!.matchAll(/(?:s\d+ ?e|\d+x|e|x|)(\d+)/g)].map((m) => Number(m[1]))
  // Two are a first and a last, as in "E01-E06"; more are each named.
  const numbers = more.length === 1 ? range(first, more[0]!) : [first, ...more]
  return numbers && { season: Number(found[1]), numbers }
}

/** What a name goes on with when no more episodes or seasons are named. */
const QUALITY = /^(?:\d{3,4}[pi]|4k|uhd|web|blu|bd|dvd|hdtv|x26\d|h ?26\d|multi|$)/
/** Half a season or one disc of it, without saying which episodes. */
const PARTIAL = /^ (?:[~-] )?(?:part|pt|p|vol|volume|cour|dis[ck]|d) ?\d/
const PACK = /^(?:s\d{1,4}|seasons?|series|complete|the complete|specials)\b/

/** Seasons, or a whole series, at the start of what follows a title. */
function packIn(rest: string): Has | null {
  const after = rest.replace(/^(?:the )?complete\b ?/, '')
  const isComplete = after !== rest
  // "S01S02S03"
  const text = after.replace(/(?<=s\d{1,2})(?=s\d)/g, ' ')
  const first = /^(?:s|(seasons|season|series) )(\d{1,4})\b/.exec(text)
  if (!first) {
    if (/^specials\b/.test(text)) {
      return { seasons: [0] }
    }
    const all = /^(?:(?:tv )?series|collection|box ?set)\b/.test(text) || QUALITY.test(text)
    return isComplete && all ? { series: true } : null
  }
  const isPlural = first[1] === 'seasons'
  const seasons = [Number(first[2])]
  let left = text.slice(first[0].length)
  for (;;) {
    const next = /^ (?:(~|-|to|and) )?(s|season )?(\d{1,4})\b/.exec(left)
    if (!next) {
      break
    }
    const [all, between, named, digits] = next
    const number = Number(digits)
    const isSeason = named || isPlural || between === '~' || between === 'to' || between === 'and'
    if (!named && digits!.length > 2 && (isSeason || digits!.length > 3)) {
      // A year, or a resolution without its p.
      break
    }
    if (!isSeason) {
      // "S2 - 05" is an episode, and so is "S2 05".
      return digits!.length > 1 ? { season: seasons[0]!, numbers: [number] } : null
    }
    if (between && between !== 'and') {
      const more = range(seasons.at(-1)!, number)
      if (!more) {
        return null
      }
      seasons.push(...more.slice(1))
    } else {
      seasons.push(number)
    }
    left = left.slice(all.length)
  }
  return PARTIAL.test(left) ? null : { seasons: [...new Set(seasons)] }
}

/** An episode or several, in an order without seasons. */
export function absoluteIn(text: string): number[] | null {
  const found = /^(?:(?:ep|e|episodes?) ?)?(\d{1,4})(?: (?:~|-|to) (\d{1,4}))?(?:v\d)?\b/.exec(text)
  if (!found) {
    return null
  }
  const first = Number(found[1])
  return (found[2] && range(first, Number(found[2]))) || [first]
}

// ── Movies ──────────────────────────────────────────────────────────────────

/** The IDs an indexer gave, by provider. 0 or missing when it gave none. */
export type Ids = { tmdb?: number; tvdb?: number; imdb?: number }

/** Whether an ID says it's the same (true) or another (false); null if none does. */
function sameId(item: Item, ids: Ids): boolean | null {
  let same: boolean | null = null
  for (const [provider, value] of item.external_ids) {
    const theirs = ids[provider as keyof Ids]
    if (theirs) {
      if (theirs === Number(value.replace(/^tt/, ''))) {
        return true
      }
      same = false
    }
  }
  return same
}

const yearOf = (seconds: number) => new Date(seconds * 1000).getUTCFullYear()

export function matchMovie(name: string, item: Item, ids: Ids = {}): Match {
  if (numbersIn(plain(name))) {
    return no('title')
  }
  const same = sameId(item, ids)
  if (same !== null) {
    // Also finds names with a translated title.
    return same ? { ok: true } : no('title')
  }
  const rest = afterTitle(name, item.title)
  if (rest === null) {
    return no('title')
  }
  const year = /^(?:19|20)\d\d\b/.exec(rest)?.[0]
  if (!year) {
    // "Sintel 1080p" lacks a year; "Sintel Returns 2019" is another film.
    return no(QUALITY.test(rest) ? 'unreadable' : 'title')
  }
  if (item.airs_at != null && Math.abs(yearOf(item.airs_at) - Number(year)) > 1) {
    return no('year')
  }
  return { ok: true }
}

// ── Series ──────────────────────────────────────────────────────────────────

/** Whether a release is of this series, and which of its episodes it says it has. */
export function matchSeries(name: string, series: Series): SeriesMatch {
  const after = afterTitle(name, series.title)
  if (after === null) {
    return no('title')
  }
  // Perhaps a year or country: "The Office US", which may or may not be ours.
  const extra = /^(?:((?:19|20)\d\d) )?(?:(us|uk|au|nz|ca) )?(?:((?:19|20)\d\d) )?/.exec(after)!
  const rest = noDash(after.slice(extra[0].length))
  const year = extra[1] ?? extra[3]
  const country = extra[2]?.toUpperCase()

  const isSeasonal = series.episodes.some((e) => e.number?.season != null)
  let has: Has | null = numbersIn(rest, true) ?? packIn(rest)
  if (!isSeasonal) {
    if (!has) {
      const numbers = absoluteIn(rest)
      has = numbers && { season: null, numbers }
    } else if ('numbers' in has && has.season === 1) {
      // The first season's numbers are the same as those without seasons.
      has.season = null
    } else if ('seasons' in has) {
      // Which episodes those are, this order doesn't say.
      return no('unreadable')
    }
  }
  if (!has) {
    // "Night Harbor Patrol S02E04" is another series; "Night Harbor 05" can't be read.
    const isOther = numbersIn(rest) !== null || (/^\p{L}/u.test(rest) && !PACK.test(rest))
    return no(isOther ? 'title' : 'unreadable')
  }
  if (year && !wasOn(series, Number(year))) {
    return no('year')
  }
  const covers = coversOf(has, series)
  return covers ? { ok: true, has, covers, ...(country && { country }) } : no('episode')
}

/** A year in a name is when the series began, or sometimes its season. */
function wasOn({ episodes }: Series, year: number) {
  const years = episodes.flatMap((e) => (e.airs_at == null ? [] : [yearOf(e.airs_at)]))
  return years.length === 0 || (year >= Math.min(...years) - 1 && year <= Math.max(...years) + 1)
}

/** As the server takes it. Null if the series doesn't have all those episodes. */
function coversOf(has: Has, { episodes }: Series): Covers | null {
  if ('series' in has) {
    return { series: true }
  }
  if ('seasons' in has) {
    return episodes.some((e) => has.seasons.includes(e.number?.season ?? -1))
      ? { seasons: has.seasons }
      : null
  }
  const ids = has.numbers.map(
    (n) =>
      episodes.find((e) => e.number?.number === n && (e.number.season ?? null) === has.season)
        ?.item_id,
  )
  return ids.every((id) => id !== undefined) ? { episodes: ids } : null
}

/** The episodes a result has that are out, by ID. */
export function coveredBy(covers: Covers, { episodes }: Series, now = Date.now()): number[] {
  return episodes
    .filter((e) => {
      const season = e.number?.season
      const isWhole =
        (season != null && covers.seasons?.includes(season)) ||
        (covers.series && e.number != null && season !== 0)
      const isOut = e.best_height != null || (e.airs_at != null && e.airs_at * 1000 <= now)
      return covers.episodes?.includes(e.item_id) || (isWhole && isOut)
    })
    .map((e) => e.item_id)
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `S02E05`, or `105` in an order without seasons. */
export const episodeName = (season: number | null | undefined, number: number) =>
  season == null ? String(number) : `S${pad(season)}E${pad(number)}`

/** What a pack has, for its title in Incoming. */
export function nameOf(has: Has): string {
  if ('series' in has) {
    return 'Whole series'
  }
  const list = 'seasons' in has ? has.seasons : has.numbers
  const [first, last] = [Math.min(...list), Math.max(...list)]
  if ('numbers' in has) {
    const name = episodeName(has.season, first)
    return first === last ? name : `${name}–${has.season === null ? last : `E${pad(last)}`}`
  }
  if (first === last) {
    return first === 0 ? 'Specials' : `Season ${first}`
  }
  return list.length === last - first + 1
    ? `Seasons ${first}–${last}`
    : `Seasons ${list.join(', ')}`
}

/** Lines of video, from a name. */
export function heightIn(name: string): number | undefined {
  const lines = /\b(2160|1440|1080|720|576|480)[pi]\b/i.exec(name)
  if (lines) {
    return Number(lines[1])
  }
  return /\b(?:4k|uhd)\b/i.test(name) ? 2160 : undefined
}
