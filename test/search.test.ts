import assert from 'node:assert/strict'
import { test } from 'node:test'
import { queryFor, Searches, seriesQueries } from '../src/search.ts'
import { checkSettings } from '../src/settings.ts'
import { PROWLARR_KEY, QBITTORRENT_KEY, start } from './fakes.ts'
import { episode, movie, series } from './items.ts'

const sintel = movie('Sintel', 2010, { cutoff_height: 1080 })

test('what is asked', () => {
  assert.equal(queryFor(sintel).query, 'Sintel 2010')
  assert.deepEqual(queryFor(episode('Law & Order: LA', 1, 2)), {
    type: 'tvsearch',
    query: 'Law and Order LA {season:1}{episode:2}',
    category: 5000,
  })
  assert.equal(queryFor(episode('Night Harbor', 0, 3)).query, 'Night Harbor S00E03')
  assert.equal(queryFor(episode('Sky Pirates', null, 5)).query, 'Sky Pirates 05')
  assert.throws(() => queryFor({ ...episode('X', 1, 1), number: null }), /no number/)
})

test('the best first, without wrong ones, each torrent once', async (t) => {
  const fakes = await start(t)
  fakes.indexers.push(
    { id: 2, name: 'Two', enable: true, protocol: 'torrent' },
    { id: 3, name: 'Off', enable: false, protocol: 'torrent' },
    { id: 4, name: 'News', enable: true, protocol: 'usenet' },
  )
  fakes.results = {
    1: [
      fakes.release('Sintel.2010.2160p-A', { seeders: 90 }),
      fakes.release('Sintel.2010.1080p-DEAD', { seeders: 0 }),
      fakes.release('Sintel.2010.1080p-B', { seeders: 3, infoHash: 'AA' }),
      fakes.release('Sintel.Returns.2010.1080p', { seeders: 99 }),
    ],
    2: [
      fakes.release('Sintel.2010.1080p-B', { seeders: 8, infoHash: 'aa', indexer: 'Two' }),
      fakes.release('Sintel.2010.1080p-C', { seeders: 40, size: 1.5 }),
    ],
  }
  const found = await new Searches().search(fakes.settings().prowlarr, sintel)
  assert.deepEqual(
    found.map((r) => r.title),
    ['Sintel.2010.1080p-C', 'Sintel.2010.1080p-B', 'Sintel.2010.2160p-A', 'Sintel.2010.1080p-DEAD'],
  )
  assert.equal(found[1]!.note, 'One, Two · 8 seeds · 3 days old')
  assert.equal(found[0]!.size, 2)
  assert.equal(fakes.queries.length, 2)
})

test('no key gets out', async (t) => {
  const fakes = await start(t)
  fakes.results[1] = [
    fakes.release('Sintel.2010.1080p-A', { infoUrl: `${fakes.url}/x?apikey=${PROWLARR_KEY}` }),
    fakes.release('Sintel.2010.1080p-B', { infoUrl: 'https://indexer.example/x?passkey=abc' }),
    fakes.release('Sintel.2010.1080p-C', { infoUrl: 'magnet:?xt=urn:btih:abc' }),
    fakes.release('Sintel.2010.1080p-D'),
  ]
  const found = await new Searches().search(fakes.settings().prowlarr, sintel)
  assert.equal(found.length, 4)
  assert.deepEqual(found.map((r) => r.url).filter(Boolean), [
    'https://indexer.example/details/4',
  ])
  const text = JSON.stringify(found)
  assert.ok(!text.includes(PROWLARR_KEY) && !text.includes('apikey') && !text.includes('download?'))
})

test('a slow indexer is left out, and an error is one only when all fail', async (t) => {
  const fakes = await start(t)
  fakes.indexers.push({ id: 2, name: 'Two', enable: true, protocol: 'torrent' })
  fakes.results = { 1: [fakes.release('Sintel.2010.1080p-A')], 2: 'never' }
  const searches = new Searches(200)
  const at = fakes.settings().prowlarr
  assert.equal((await searches.search(at, sintel)).length, 1)
  fakes.results = { 1: [], 2: 400 }
  assert.deepEqual(await searches.search(at, sintel), [])
  fakes.results = { 1: 'never', 2: 400 }
  await assert.rejects(searches.search(at, sintel), { code: 3 })
  fakes.indexers = []
  await assert.rejects(searches.search(at, sintel), { code: 2 })
})

test('a result is for the item it was found for', async (t) => {
  const fakes = await start(t)
  fakes.results[1] = [fakes.release('Sintel.2010.1080p-A')]
  const searches = new Searches()
  const [found] = await searches.search(fakes.settings().prowlarr, sintel)
  assert.equal(searches.get(found!.id, { itemId: 1 })?.release.title, 'Sintel.2010.1080p-A')
  assert.equal(searches.get(found!.id, { seriesId: 1 }), null)
  assert.equal(searches.get('made-up', { itemId: 1 }), null)
})

const harbor = series('Night Harbor', { 0: 1, 1: 6, 2: 6 })
harbor.episodes.at(-1)!.airs_at = Date.now() / 1000 + 86400

const PACKS = [
  'Night.Harbor.S02.720p-SEASON',
  'Night.Harbor.S02.1080p-SEASON',
  'Night.Harbor.S01-S02.1080p-BOTH',
  'Night.Harbor.COMPLETE.1080p-ALL',
  'Night.Harbor.S02E04.1080p-ONE',
  'Night.Harbor.S02E03E04.1080p-TWO',
  'Night.Harbor.S01.1080p-OTHER',
  'Night.Harbor.S02E01.1080p-OTHER',
]

test('packs are found for an episode, after those with only that', async (t) => {
  const fakes = await start(t)
  fakes.results[1] = PACKS.map((name) => fakes.release(name))
  const item = { ...episode('Night Harbor', 2, 4), item_id: 204, cutoff_height: 1080 }
  const searches = new Searches()
  const found = await searches.search(fakes.settings().prowlarr, item, harbor)
  assert.deepEqual(
    found.map((r) => [r.title.split('-').at(-1), r.covers]),
    [
      ['ONE', undefined],
      ['TWO', { episodes: [203, 204] }],
      ['SEASON', { seasons: [2] }],
      ['BOTH', { seasons: [1, 2] }],
      ['ALL', { series: true }],
      ['SEASON', { seasons: [2] }],
    ],
  )
  const kept = found.map((r) => searches.get(r.id, { itemId: 204 })?.pack)
  assert.deepEqual(kept.slice(0, 4), [null, 'S02E03–E04', 'Season 2', 'Seasons 1–2'])
  assert.deepEqual(
    fakes.queries.map((q) => q.get('query')),
    ['Night Harbor {season:2}{episode:4}', 'Night Harbor {season:2}'],
  )
})

test('for missing episodes, what has most of them comes first', async (t) => {
  const fakes = await start(t)
  fakes.results[1] = PACKS.map((name) => fakes.release(name))
  const at = fakes.settings().prowlarr
  const searches = new Searches()
  const found = await searches.searchSeries(at, harbor, [204, 205])
  assert.deepEqual(
    found.map((r) => r.title.split('-').at(-1)),
    ['SEASON', 'BOTH', 'ALL', 'SEASON', 'ONE', 'TWO'],
  )
  // Each says what it has, also the single one.
  assert.deepEqual(found[4]!.covers, { episodes: [204] })
  assert.equal(searches.get(found[4]!.id, { seriesId: 9 })?.pack, null)
})

test('what is asked for a series', () => {
  const asked = (find: number[]) => seriesQueries(harbor, find).map((q) => q.query)
  assert.deepEqual(asked([104, 204, 205]), [
    'Night Harbor {season:2}',
    'Night Harbor {season:1}',
    'Night Harbor',
    'Night Harbor {season:1}{episode:4}',
    'Night Harbor {season:2}{episode:4}',
    'Night Harbor {season:2}{episode:5}',
  ])
  assert.deepEqual(asked([1, 202, 203, 204]), [
    'Night Harbor {season:2}',
    'Night Harbor S00',
    'Night Harbor',
  ])
})

test('settings are checked', async (t) => {
  const fakes = await start(t)
  const good = {
    prowlarr_url: `${fakes.url}/`,
    prowlarr_api_key: PROWLARR_KEY,
    qbittorrent_url: fakes.url,
    qbittorrent_api_key: QBITTORRENT_KEY,
    category: 'media-cabinet',
  }
  const wrong = async (changes: object) => Object.keys(await checkSettings({ ...good, ...changes }))
  assert.deepEqual(await wrong({}), [])
  assert.deepEqual(await wrong({ prowlarr_api_key: 'another' }), ['prowlarr_api_key'])
  assert.deepEqual(await wrong({ qbittorrent_api_key: 'another' }), ['qbittorrent_api_key'])
  assert.deepEqual(await wrong({ prowlarr_url: 'prowlarr:9696' }), ['prowlarr_url'])
  assert.deepEqual(await wrong({ qbittorrent_url: 'http://127.0.0.1:1' }), ['qbittorrent_url'])
  assert.deepEqual(await wrong({ path_from: '/downloads' }), ['path_to'])
  assert.deepEqual(await wrong({ path_from: 'downloads', path_to: '/x' }), ['path_from'])
})
