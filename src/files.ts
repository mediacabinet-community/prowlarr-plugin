// Which of the files in a download to import.

import { absoluteIn, afterTitle, episodeName, numbersIn, plain } from './match.ts'
import type { Item, Series } from './protocol.ts'

/** Those Media Cabinet takes for video: `scan/walk.rs`. */
const VIDEO =
  /\.(?:3gp|avi|divx|flv|m2ts|m4v|mkv|mov|mp4|mpeg|mpg|mts|ogv|ts|vob|webm|wmv)$/i
const ARCHIVE = /\.(?:rar|r\d\d|zip|7z|tar|gz|001)$/i
const EXTRA =
  /(?:^|[/ ._-])(?:sample|trailers?|featurettes?|extras?|behind[ ._-]?the[ ._-]?scenes|deleted[ ._-]scenes?|interviews?|bonus)(?:[/ ._-]|$)/i
const SAMPLE = /(?:^|[ ._-])(?:sample|trailer)(?:[ ._-]|$)/i

export interface File {
  /** Below the folder it's saved in, with `/`. */
  path: string
  size: number
}

const noVideo = (files: File[]) => ({
  problem: files.some((f) => ARCHIVE.test(f.path))
    ? 'It holds an archive, which can’t be unpacked yet.'
    : 'There’s no video in it.',
})

/** Below the release's own folder, as its name may have a word like "extras" in it. */
const inside = (path: string) => path.slice(path.indexOf('/') + 1)
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** The file to import for one item, or why there's none, for the admin. */
export function chooseVideo(files: File[], item: Item): { path: string } | { problem: string } {
  const all = files.filter((f) => VIDEO.test(f.path))
  if (all.length === 0) {
    return noVideo(files)
  }
  // A title can have such a word too, so when nothing else is left they count after all.
  const main = all.filter((f) => !EXTRA.test(inside(f.path)))
  const videos = (main.length > 0 ? main : all).toSorted((a, b) => b.size - a.size)
  if (item.kind === 'movie') {
    return { path: videos[0]!.path }
  }
  const { season, number } = item.number ?? {}
  const numbered = videos.map((f) => ({ path: f.path, has: numbersIn(plain(baseOf(f.path))) }))
  const right = numbered.find(
    ({ has }) =>
      has?.numbers.length === 1 && has.season === (season ?? 1) && has.numbers[0] === number,
  )
  if (right) {
    return { path: right.path }
  }
  if (numbered.length === 1 && !numbered[0]!.has) {
    return { path: numbered[0]!.path }
  }
  return { problem: 'None of the videos in it is this episode.' }
}

// ── Packs ───────────────────────────────────────────────────────────────────

/** What's needed of a series to tell its files apart. */
export type Numbering = {
  series_id: number
  title: string
  episodes: Pick<Series['episodes'][number], 'item_id' | 'number'>[]
}

interface Numbers {
  season: number | null
  numbers: number[]
}

/** The season a file's folder is for: the closest that says so. */
function seasonOfFolder(path: string): number | null {
  for (const folder of path.split('/').slice(0, -1).reverse()) {
    const text = plain(folder)
    if (/^specials\b/.test(text)) {
      return 0
    }
    // A folder for several seasons says nothing about one file.
    const found = [...text.matchAll(/\b(?:s|season |series )(\d{1,4})\b(?! (?:[~-]|to|and) )/g)]
    if (found.length === 1) {
      return Number(found[0]![1])
    }
  }
  return null
}

/** The episodes a file is, from its name, and the folder it's in if that's needed. */
function numbersOf(path: string, series: Numbering): Numbers | null {
  const isSeasonal = series.episodes.some((e) => e.number?.season != null)
  const base = baseOf(path).replace(/\.[^.]*$/, '')
  const named = numbersIn(plain(base))
  if (named) {
    if (isSeasonal) {
      return named
    }
    return named.season === 1 ? { ...named, season: null } : null
  }
  const season = isSeasonal ? seasonOfFolder(path) : null
  if (isSeasonal && season === null) {
    return null
  }
  // "Night Harbor - 04", "04 - The Title" or "E04".
  const numbers = absoluteIn(afterTitle(base, series.title) ?? plain(base))
  return numbers && { season, numbers }
}

/** The episodes of the series that a file has, by ID. */
export function episodesIn(path: string, series: Numbering): number[] {
  const has = numbersOf(path, series)
  return series.episodes
    .filter(
      ({ number: n }) =>
        has && n?.number != null && (n.season ?? null) === has.season && has.numbers.includes(n.number),
    )
    .map((e) => e.item_id)
}

/**
 * The file for each of the `wanted` episodes, where there is one. A problem if
 * the numbers don't fit the series: then none of them can be trusted.
 */
export function filesByEpisode<F extends File>(
  files: F[],
  series: Numbering,
  wanted: number[],
): { files: Map<number, F> } | { problem: string } {
  const all = files.filter((f) => VIDEO.test(f.path))
  if (all.length === 0) {
    return noVideo(files)
  }
  const known = new Map<string, number>()
  const seasons = new Set<number | null>()
  for (const { item_id: id, number: n } of series.episodes) {
    if (n?.number != null) {
      known.set(episodeName(n.season, n.number), id)
      if (wanted.includes(id)) {
        seasons.add(n.season ?? null)
      }
    }
  }
  const found = new Map<number, F>()
  let readable = 0
  // The largest first, for an episode that's there twice.
  for (const file of all.toSorted((a, b) => b.size - a.size)) {
    const below = inside(file.path)
    const folder = below.slice(0, below.length - baseOf(below).length)
    if (EXTRA.test(folder) || SAMPLE.test(baseOf(below))) {
      continue
    }
    const has = numbersOf(file.path, series)
    if (!has) {
      continue
    }
    readable++
    for (const number of has.numbers) {
      const name = episodeName(has.season, number)
      const id = known.get(name)
      if (id !== undefined) {
        if (!found.has(id)) {
          found.set(id, file)
        }
      } else if (seasons.has(has.season) && has.season !== 0) {
        // Everyone numbers specials in their own way, so those say nothing.
        return {
          problem: `Its episodes are numbered in another way: it has ${name}, and Media Cabinet doesn’t.`,
        }
      }
    }
  }
  if (readable === 0) {
    return { problem: 'The names of the files don’t say which episodes they are.' }
  }
  return { files: new Map([...found].filter(([id]) => wanted.includes(id))) }
}
