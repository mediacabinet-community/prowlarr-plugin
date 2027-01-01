import type { Item, Series } from '../src/protocol.ts'

export const movie = (title: string, year: number, more: Partial<Item> = {}): Item => ({
  item_id: 1,
  kind: 'movie',
  title,
  airs_at: Date.UTC(year, 5, 1) / 1000,
  external_ids: [],
  ...more,
})

export const episode = (series: string, season: number | null, number: number): Item => ({
  item_id: 2,
  kind: 'episode',
  title: 'An Episode',
  airs_at: null,
  series_id: 9,
  series_title: series,
  number: { style: season === null ? 'absolute' : 'season', season, number },
  external_ids: [],
})

/**
 * With as many episodes in each season as given, a week apart from March 2019.
 * The IDs are season and number: S02E04 is 204. One list is an order without seasons.
 */
export function series(title: string, seasons: Record<number, number> | number): Series {
  const numbers =
    typeof seasons === 'number'
      ? Array.from({ length: seasons }, (_, i) => [null, i + 1] as const)
      : Object.entries(seasons).flatMap(([season, count]) =>
          Array.from({ length: count }, (_, i) => [Number(season), i + 1] as const),
        )
  return {
    series_id: 9,
    title,
    external_ids: [],
    cutoff_height: 1080,
    episodes: numbers.map(([season, number], i) => ({
      item_id: (season ?? 0) * 100 + number,
      title: `Episode ${number}`,
      number: { style: season === null ? 'absolute' : 'season', season, number },
      airs_at: Date.UTC(2019, 2, 1) / 1000 + i * 7 * 86400,
      best_height: null,
    })),
  }
}
