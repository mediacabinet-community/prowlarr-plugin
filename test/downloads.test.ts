import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Cabinet } from '../src/cabinet.ts'
import { Downloads } from '../src/downloads.ts'
import { Jobs } from '../src/jobs.ts'
import type { Item } from '../src/protocol.ts'
import type { Release } from '../src/prowlarr.ts'
import { itemOf } from '../src/search.ts'
import { type Fakes, PROWLARR_KEY, start, until } from './fakes.ts'
import { episode, movie, series } from './items.ts'

const NAME = 'Sintel.2010.1080p-A'
const sintel = movie('Sintel', 2010)

async function setUp(t: TestContext, folder = ':memory:') {
  const fakes = await start(t)
  const jobs = new Jobs(folder)
  return { fakes, jobs, downloads: run(t, fakes, jobs) }
}

function run(t: TestContext, fakes: Fakes, jobs: Jobs) {
  const downloads = new Downloads(jobs, new Cabinet(fakes.url, 'token'), {
    poll: 5,
    missing: 60,
    retry: 10,
    settle: 20,
  })
  downloads.update('plugin:1', fakes.settings())
  t.after(() => downloads.stop())
  return downloads
}

const one = (downloads: Downloads, item: Item, id: string, release: Release) =>
  downloads.pick(id, { release, series: null, pack: null }, [{ item }])

const states = (fakes: Fakes) => fakes.reports.map((r) => r?.state ?? 'removed')
const last = (fakes: Fakes) => fakes.reports.at(-1)

test('from a pick to an import', async (t) => {
  const { fakes, downloads } = await setUp(t)
  one(downloads, sintel, 'r', fakes.release(NAME))
  // The same pick again is one; another for the item is refused.
  assert.deepEqual(downloads.notYet([1], 'r'), [])
  assert.throws(() => downloads.notYet([1], 'other'), /already getting/)
  await until('added', () => fakes.torrents!.size === 1)
  fakes.set({ progress: 0.456 })
  await until('progress', () => last(fakes)?.detail?.progress === 0.45)
  fakes.finish()
  await until('complete', () => last(fakes)?.state === 'complete')
  assert.deepEqual([...new Set(states(fakes))], ['queued', 'active', 'importing', 'complete'])
  assert.deepEqual(fakes.imports, [
    { path: `/data/torrents/${NAME}.mkv`, item: 'item:1', mode: 'hardlink', replace: false },
  ])
  assert.deepEqual([fakes.added, fakes.removed.length], [1, 0])
  assert.deepEqual(downloads.notYet([1], 'r'), [1])
  // Cancelling what's done leaves the torrent alone.
  await downloads.cancel(1)
  assert.deepEqual([last(fakes), fakes.removed.length], [null, 0])
})

test('only changes are reported', async (t) => {
  const { fakes, downloads } = await setUp(t)
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('active', () => last(fakes)?.state === 'active')
  const count = fakes.reports.length
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(fakes.reports.length, count)
})

test('cancel removes only what the plugin added', async (t) => {
  const { fakes, downloads } = await setUp(t)
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('active', () => last(fakes)?.state === 'active')
  await downloads.cancel(1)
  assert.deepEqual([last(fakes), fakes.removed.length], [null, 1])
  // Again: nothing more is removed, even if someone added it since.
  fakes.put(`${NAME}.mkv`)
  await downloads.cancel(1)
  assert.equal(fakes.removed.length, 1)
  await assert.rejects(downloads.cancel(77), { code: 1 })
})

test('a torrent that was there already is used, and kept on cancel', async (t) => {
  const { fakes, downloads } = await setUp(t)
  const release = fakes.release(NAME)
  fakes.put(`${NAME}.mkv`, 'mine')
  one(downloads, sintel, 'r', release)
  await until('active', () => last(fakes)?.state === 'active')
  await downloads.cancel(1)
  assert.deepEqual([fakes.added, fakes.removed.length], [0, 0])
})

test('a torrent for two items goes when neither needs it', async (t) => {
  const { fakes, downloads } = await setUp(t)
  const release = fakes.release(NAME)
  const other = { ...sintel, item_id: 5 }
  one(downloads, sintel, 'r', release)
  await until('active', () => last(fakes)?.state === 'active')
  one(downloads, other, 's', release)
  await until('both', () => states(fakes).filter((s) => s === 'active').length === 2)
  await downloads.cancel(1)
  assert.equal(fakes.removed.length, 0)
  await downloads.cancel(5)
  assert.deepEqual([fakes.added, fakes.removed.length], [1, 1])
})

test('cancelled while the torrent is still being fetched', async (t) => {
  const { fakes, downloads } = await setUp(t)
  one(downloads, sintel, 'r', fakes.release(NAME))
  await downloads.cancel(1)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual([fakes.added, last(fakes)], [0, null])
})

test('a cancel that can’t reach qBittorrent changes nothing', async (t) => {
  const { fakes, downloads } = await setUp(t)
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('active', () => last(fakes)?.state === 'active')
  const torrents = fakes.torrents
  fakes.torrents = null
  await assert.rejects(downloads.cancel(1), { code: 3 })
  await until('says so', () => /can’t be reached/.test(last(fakes)?.message ?? ''))
  fakes.torrents = torrents
  await until('goes on', () => last(fakes)?.message === undefined)
})

test('failures say why, without the key', async (t) => {
  const { fakes, downloads } = await setUp(t)
  const cases: [string, () => void, RegExp][] = [
    ['gone', () => (fakes.files = {}), /doesn’t have this torrent/],
    ['archive', () => (fakes.files['1'] = 'x.rar'), /archive/],
  ]
  for (const [id, change, expected] of cases) {
    fakes.files = {}
    const release = fakes.release(NAME)
    change()
    one(downloads, sintel, id, release)
    await until(id, () => expected.test(last(fakes)?.message ?? ''))
    assert.equal(last(fakes)?.state, 'failed')
  }
  assert.equal(fakes.added, 0)
  assert.ok(!JSON.stringify(fakes.reports).includes(PROWLARR_KEY))
})

test('removed in qBittorrent', async (t) => {
  const { fakes, downloads } = await setUp(t)
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('active', () => last(fakes)?.state === 'active')
  fakes.torrents!.clear()
  await until('failed', () => /removed from/.test(last(fakes)?.message ?? ''))
})

test('an import that finished without an answer', async (t) => {
  const { fakes, downloads } = await setUp(t)
  fakes.importAnswers = ['drop', 409]
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('added', () => fakes.torrents!.size === 1)
  fakes.finish()
  await until('complete', () => last(fakes)?.state === 'complete')
  assert.equal(fakes.imports.length, 2)
})

test('an import that is refused', async (t) => {
  const { fakes, downloads } = await setUp(t)
  fakes.importAnswers = [409]
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('added', () => fakes.torrents!.size === 1)
  fakes.finish()
  await until('failed', () => last(fakes)?.state === 'failed')
  assert.deepEqual([last(fakes)?.message, fakes.imports.length], ['error 409', 1])
})

test('restarts', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'plugin-test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  const { fakes, jobs, downloads } = await setUp(t, folder)
  one(downloads, sintel, 'r', fakes.release(NAME))
  await until('active', () => last(fakes)?.state === 'active')
  // One that hadn't got as far as qBittorrent.
  jobs.add({ item: episode('Night Harbor', 1, 1) }, 'x', 'Night.Harbor.S01E01')
  downloads.stop()
  await new Promise((resolve) => setTimeout(resolve, 50))
  jobs.close()
  fakes.finish()
  const again = new Jobs(folder)
  t.after(() => again.close())
  run(t, fakes, again)
  await until('both ended', () => {
    const all = states(fakes)
    return all.includes('complete') && all.includes('failed')
  })
  assert.deepEqual([fakes.added, fakes.imports.length], [1, 1])
})

// ── Packs ───────────────────────────────────────────────────────────────────

const harbor = series('Night Harbor', { 0: 1, 1: 6, 2: 6 })
const file = (n: number | string) => `Night.Harbor.S02E0${n}.1080p.mkv`
const SEASON = [1, 2, 3, 4, 5, 6].map(file)

/** Picks episodes of a pack with these files: IDs such as 204, and which to replace. */
function pack(
  { fakes, downloads }: { fakes: Fakes; downloads: Downloads },
  files: string[],
  ids: number[],
  { replace = [] as number[], result = 'p', release = fakes.release('Night.Harbor.S02') } = {},
) {
  fakes.files[String(Object.keys(fakes.files).length)] = files
  const picked = ids.map((id) => ({ item: itemOf(harbor, id), replace: replace.includes(id) }))
  downloads.pick(result, { release, series: harbor, pack: 'Season 2' }, picked)
  return release
}

const stateOf = (fakes: Fakes, id: number) => {
  const report = fakes.on(id)
  return typeof report === 'object' ? report.state : report
}

test('a pack: only what was picked, each imported when it’s done', async (t) => {
  const all = await setUp(t)
  const { fakes } = all
  pack(all, [...SEASON, 'Sample/sample.mkv', 'info.nfo'], [204, 205, 206], { replace: [205] })
  await until('chosen', () => fakes.torrents!.size === 1 && fakes.chosen().length === 3)
  assert.deepEqual(fakes.chosen(), [file(4), file(5), file(6)])
  await until('started', () => fakes.torrent().state === 'downloading')
  fakes.torrent().files[3]!.progress = 1
  fakes.torrent().files[4]!.progress = 0.5
  await until('the first', () => stateOf(fakes, 204) === 'complete')
  await until('progress', () => {
    const report = fakes.on(205)
    return typeof report === 'object' && report.detail?.progress === 0.5
  })
  assert.equal(stateOf(fakes, 206), 'active')
  fakes.finish()
  await until('the rest', () => [205, 206].every((id) => stateOf(fakes, id) === 'complete'))
  const path = (n: number) => `/data/torrents/Pack/${file(n)}`
  assert.deepEqual(fakes.imports, [
    { path: path(4), mode: 'hardlink', item: 'item:204', replace: false },
    { path: path(5), mode: 'hardlink', item: 'item:205', replace: true },
    { path: path(6), mode: 'hardlink', item: 'item:206', replace: false },
  ])
  const groups = new Set(fakes.reports.map((r) => JSON.stringify(r?.group)))
  assert.equal(groups.size, 1)
  assert.equal(fakes.reports[0]!.group!.title, 'Night Harbor · Season 2')
  assert.equal(fakes.added, 1)
  // All done, so there's nothing to cancel.
  await assert.rejects(all.downloads.cancelGroup(fakes.reports[0]!.group!.id), { code: 1 })
})

test('unfinished files in another folder are imported once all is done', async (t) => {
  const all = await setUp(t)
  const { fakes } = all
  pack(all, SEASON, [204, 205])
  await until('started', () => fakes.torrents!.size === 1 && fakes.chosen().length === 2)
  fakes.set({ download_path: '/downloads/unfinished' })
  fakes.torrent().files[3]!.progress = 1
  await until('waits', () => {
    const report = fakes.on(204)
    return typeof report === 'object' && /rest of the pack/.test(report.message ?? '')
  })
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(fakes.imports.length, 0)
  fakes.finish()
  await until('both', () => fakes.imports.length === 2)
})

test('an episode that isn’t in the pack fails, and the others go on', async (t) => {
  const all = await setUp(t)
  const { fakes } = all
  pack(all, SEASON.slice(0, 5), [205, 206])
  await until('failed', () => stateOf(fakes, 206) === 'failed')
  assert.match(JSON.stringify(fakes.on(206)), /Not in this pack/)
  await until('added', () => fakes.torrents!.size === 1)
  await until('chosen', () => fakes.chosen().length === 1)
  fakes.finish()
  await until('complete', () => stateOf(fakes, 205) === 'complete')
})

test('a pack in another order fails before anything is downloaded', async (t) => {
  const all = await setUp(t)
  const { fakes } = all
  pack(all, [...SEASON, file(7)], [204, 205])
  await until('failed', () => [204, 205].every((id) => stateOf(fakes, id) === 'failed'))
  assert.match(JSON.stringify(fakes.on(204)), /numbered in another way: it has S02E07/)
  assert.equal(fakes.added, 0)
})

test('a magnet’s files are only known later', async (t) => {
  const all = await setUp(t)
  const { fakes } = all
  fakes.isMagnet = true
  const go = async (files: string[], ids: number[], result: string) => {
    pack(all, files, ids, { result })
    await until('waits', () => JSON.stringify(fakes.on(ids[0]!) ?? '').includes('list of files'))
    // As it was told to do once it has the list.
    fakes.set({ state: 'stoppedDL' })
  }
  await go([...SEASON, file(7)], [204, 205], 'wrong')
  await until('failed', () => [204, 205].every((id) => stateOf(fakes, id) === 'failed'))
  // Of no use, so it's removed.
  assert.equal(fakes.removed.length, 1)
  await go(SEASON, [203], 'right')
  await until('goes on', () => fakes.torrent().state === 'downloading')
  assert.deepEqual(fakes.chosen(), [file(3)])
})

test('a double episode is imported once, as both', async (t) => {
  const all = await setUp(t)
  const { fakes } = all
  const files = [file(1), file('2E03'), file('4-E05'), file(6)]
  pack(all, files, [202, 203, 204], { replace: [202, 203, 204] })
  await until('chosen', () => fakes.torrents!.size === 1 && fakes.chosen().length === 2)
  fakes.finish()
  await until('all', () => [202, 203, 204].every((id) => stateOf(fakes, id) === 'complete'))
  assert.deepEqual(
    fakes.imports.map(({ item, episodes, replace }) => ({ item, episodes, replace })),
    [
      { item: 'item:9', episodes: ['S02E02', 'S02E03'], replace: true },
      // S02E05 wasn't asked for, so its file stays.
      { item: 'item:9', episodes: ['S02E04', 'S02E05'], replace: false },
    ],
  )
})

test('cancelling one episode of a pack, and then the rest', async (t) => {
  const all = await setUp(t)
  const { fakes, downloads } = all
  pack(all, SEASON, [203, 204, 205])
  await until('chosen', () => fakes.torrents!.size === 1 && fakes.chosen().length === 3)
  fakes.torrent().files[2]!.progress = 1
  await until('the first', () => stateOf(fakes, 203) === 'complete')
  await downloads.cancel(204)
  assert.equal(fakes.on(204), 'removed')
  assert.deepEqual(fakes.chosen(), [file(3), file(5)])
  await downloads.cancelGroup(fakes.reports[0]!.group!.id)
  assert.deepEqual([stateOf(fakes, 203), fakes.on(205)], ['complete', 'removed'])
  // What was imported goes on seeding.
  assert.deepEqual([fakes.removed.length, fakes.chosen()], [0, [file(3)]])
})

test('cancelling a whole pack removes the torrent', async (t) => {
  const all = await setUp(t)
  const { fakes, downloads } = all
  pack(all, SEASON, [204, 205, 206])
  await until('chosen', () => fakes.torrents!.size === 1 && fakes.chosen().length === 3)
  await downloads.cancelGroup(fakes.reports[0]!.group!.id)
  assert.equal(fakes.removed.length, 1)
  assert.ok([204, 205, 206].every((id) => fakes.on(id) === 'removed'))
  await assert.rejects(downloads.cancelGroup('another'), { code: 1 })
})

test('more episodes from a pack that’s there already', async (t) => {
  const all = await setUp(t)
  const { fakes, downloads } = all
  const release = pack(all, SEASON, [204])
  await until('chosen', () => fakes.torrents!.size === 1 && fakes.chosen().length === 1)
  // One by itself isn't shown as a group.
  assert.equal(fakes.reports[0]!.group, undefined)
  assert.deepEqual(downloads.notYet([204, 205], 'p'), [205])
  assert.throws(() => downloads.notYet([204, 205], 'q'), /already getting Night Harbor S02E04 from/)
  pack(all, SEASON, [205], { release })
  await until('both', () => fakes.chosen().length === 2)
  await downloads.cancel(204)
  assert.deepEqual([fakes.chosen(), fakes.removed.length, fakes.added], [[file(5)], 0, 1])
  await downloads.cancel(205)
  assert.equal(fakes.removed.length, 1)
})

test('a pack goes on after a restart, each file imported once', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'plugin-test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  const all = await setUp(t, folder)
  const { fakes, jobs, downloads } = all
  pack(all, SEASON, [204, 205])
  await until('chosen', () => fakes.torrents!.size === 1 && fakes.chosen().length === 2)
  fakes.torrent().files[3]!.progress = 1
  await until('the first', () => stateOf(fakes, 204) === 'complete')
  await until('saved', () => jobs.latest(204)!.reported)
  downloads.stop()
  await new Promise((resolve) => setTimeout(resolve, 50))
  jobs.close()
  fakes.finish()
  const again = new Jobs(folder)
  t.after(() => again.close())
  run(t, fakes, again)
  await until('the other', () => stateOf(fakes, 205) === 'complete')
  assert.deepEqual([fakes.added, fakes.imports.length], [1, 2])
})
