// The plugin against a real Media Cabinet, Prowlarr and qBittorrent, as an
// admin would use it. Run by `scripts/dev-stack.mjs test`.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const settings = JSON.parse(readFileSync(join(root, 'dev-data/settings.json'), 'utf8'))
const server = process.env.CABINET_URL
const step = (text) => console.log(`e2e: ${text}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what, attempt, seconds = 40) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const got = await attempt()
    if (got) {
      return got
    }
    if (Date.now() > end) {
      throw new Error(`never: ${what}`)
    }
    await sleep(300)
  }
}

// ── The plugin, the server and qBittorrent ──────────────────────────────────

let output = ''
let plugin
function startPlugin() {
  plugin = spawn(process.execPath, [join(root, 'src/main.ts')])
  for (const stream of [plugin.stdout, plugin.stderr]) {
    stream.on('data', (text) => {
      output += text
      process.stdout.write(`  ${text}`)
    })
  }
}
process.on('exit', () => plugin?.kill())

let cookie = ''
async function api(method, path, body) {
  const response = await fetch(`${server}/api${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? cookie
  const text = await response.text()
  output += text
  const json = text ? JSON.parse(text) : null
  if (!response.ok) {
    throw new Error(json.error)
  }
  return json
}

const torrents = async () => {
  const response = await fetch(`${settings.qbittorrent_url}/api/v2/torrents/info`, {
    headers: { authorization: `Bearer ${settings.qbittorrent_api_key}` },
  })
  return response.json()
}

// ── As an admin ─────────────────────────────────────────────────────────────

let id
let wanted
const itemOf = (title, number) =>
  wanted.find((i) => (i.series_title ?? i.title) === title && (!number || number(i.number)))

const find = async (item) =>
  (await api('POST', `/items/${item.item_id}/fetchers/${id}/search`)).results

async function pick(item, ending, replace) {
  const results = await find(item)
  const result = results.find((r) => r.title.endsWith(ending))
  assert.ok(result, `${ending} isn't among ${results.map((r) => r.title)}`)
  const send = () =>
    api('POST', `/items/${item.item_id}/fetchers/${id}/pick`, {
      result_id: result.id,
      replace,
    })
  await send()
  return send
}

const cancel = (item) => api('POST', `/items/${item.item_id}/fetchers/${id}/cancel`)

async function report(item) {
  const page = await api('GET', '/acquisitions')
  const all = Object.values(page).filter(Array.isArray).flat()
  const found = all.find((a) => (a.item_id ?? a.item?.id ?? a.item?.item_id) === item.item_id)
  return found?.acquisition ?? found
}

const torrentFiles = async (ending) => {
  const torrent = (await torrents()).find((t) => t.name.endsWith(ending))
  if (!torrent) {
    return []
  }
  const response = await fetch(
    `${settings.qbittorrent_url}/api/v2/torrents/files?hash=${torrent.hash}`,
    { headers: { authorization: `Bearer ${settings.qbittorrent_api_key}` } },
  )
  return response.json()
}

const reportIs = (item, state, message = /^/) =>
  until(`${item.title} ${state} ${message}`, async () => {
    const now = await report(item)
    return now?.state === state && message.test(now.message ?? '') && now
  })

async function main() {
  startPlugin()
  await api('POST', '/auth/login', {
    name: process.env.CABINET_TEST_NAME,
    password: process.env.CABINET_TEST_PASSWORD,
  })
  await until('connected', async () => {
    const found = (await api('GET', '/plugins')).find((p) => p.name === 'Prowlarr')
    id = found?.id
    return found?.connected
  })
  const save = (changes) =>
    api('PUT', `/plugins/${id}/settings`, { settings: { ...settings, ...changes } })
  const [prowlarr, qbittorrent] = [
    await save({ prowlarr_api_key: 'wrong-key-0123456789' }),
    await save({ qbittorrent_api_key: `qbt_${'x'.repeat(28)}` }),
  ]
  assert.deepEqual(Object.keys(prowlarr.errors), ['prowlarr_api_key'])
  assert.deepEqual(Object.keys(qbittorrent.errors), ['qbittorrent_api_key'])
  assert.equal((await save({})).saved, true)
  step('wrong keys are refused by name, and right ones saved')

  wanted = (await api('GET', '/wanted?limit=1000')).items
  const bunny = itemOf('Big Buck Bunny')
  const sintel = itemOf('Sintel')
  const steel = itemOf('Tears of Steel')
  const numbered = (season, number) =>
    itemOf('Night Harbor', (n) => n.season === season && n.number === number)
  const first = numbered(1, 4)
  const missing = [4, 5, 6].map((n) => numbered(2, n))

  const titles = async (item) => (await find(item)).map((r) => r.title)
  assert.deepEqual((await titles(bunny)).toSorted(), [
    'Big.Buck.Bunny.2008.1080p.BluRay.x264-MOCK',
    'Big.Buck.Bunny.2008.2160p.WEB-DL.H265-SLOW',
    'Big.Buck.Bunny.2008.720p.WEB-DL.H264-MOCK',
  ])
  // In the order for missing episodes: this server has no wanted height, so the
  // highest goes first.
  const PACKS = [
    'Night.Harbor.S01-S02.2160p.WEB-DL.H265-SLOW',
    'Night.Harbor.S02.1080p.WEB-DL.H264-PACK',
    'Night.Harbor.S02.720p.WEB-DL.H264-SHORT',
    'Night.Harbor.S02.480p.DVDRip-ORDER',
  ]
  assert.deepEqual((await titles(missing[0])).toSorted(), [
    'Night.Harbor.2019.S02E04.720p.HDTV.x264-MOCK',
    'Night.Harbor.S02E04.1080p.WEB-DL.H264-MOCK',
    ...PACKS,
  ].toSorted())
  assert.equal((await titles(missing[0]))[0], 'Night.Harbor.S02E04.1080p.WEB-DL.H264-MOCK')
  step('Find shows the right releases and none of the wrong ones')

  const imported = async (item, ending) => {
    await pick(item, ending)
    await reportIs(item, 'complete')
    const left = (await api('GET', '/wanted?limit=1000')).items
    assert.ok(!left.some((i) => i.item_id === item.item_id), `${item.title} is still wanted`)
    step(`${ending}: downloaded, imported and no longer wanted`)
  }

  const slowly = async () => {
    const again = await pick(bunny, '-SLOW')
    await again()
    await until('progress', async () => (await report(bunny))?.detail?.progress > 0)
    const category = (await torrents()).find((t) => t.name.includes('-SLOW')).category
    assert.equal(category, 'media-cabinet')
    await assert.rejects(pick(bunny, '1080p.BluRay.x264-MOCK'), /already getting/)
  }
  const failing = async () => {
    await pick(steel, '-PACKED')
    await reportIs(steel, 'failed', /archive/)
    await pick(steel, '-GONE')
    await reportIs(steel, 'failed', /doesn’t have this torrent/)
    step('an archive and a dead link fail, and say why')
  }
  const waiting = async () => {
    await pick(sintel, '-MAGNET')
    await reportIs(sintel, 'active', /list of files/)
    await cancel(sintel)
    await pick(sintel, '-DEAD')
    await reportIs(sintel, 'active', /No seeds/)
    await cancel(sintel)
    step('a magnet without a source and one without seeds wait, and can be cancelled')
    await imported(sintel, '1080p.BluRay.x264-MOCK')
  }

  const seriesId = first.series_id
  const pickPack = async (ending, episodes) => {
    const { results } = await api('POST', `/series/${seriesId}/fetchers/${id}/search`, {
      episodes: missing.map((e) => e.item_id),
    })
    const result = results.find((r) => r.title.endsWith(ending))
    assert.ok(result, `${ending} isn't among ${results.map((r) => r.title)}`)
    await api('POST', `/series/${seriesId}/fetchers/${id}/pick`, {
      result_id: result.id,
      episodes,
    })
    return results
  }
  const get = (items, replace = false) => items.map((e) => ({ item_id: e.item_id, replace }))
  const packs = async () => {
    const [four, five, six] = missing
    const results = await pickPack('-ORDER', get(missing))
    assert.deepEqual(
      results.map((r) => r.title).filter((t) => PACKS.includes(t)),
      PACKS,
    )
    assert.equal(results[1].covers.episodes.length, 6)
    await Promise.all(missing.map((e) => reportIs(e, 'failed', /another way: it has S02E07/)))
    assert.deepEqual(await torrentFiles('-ORDER'), [])
    step('a pack in another order fails as a whole, before it downloads')

    await pickPack('H265-SLOW', get(missing))
    const chosen = async () =>
      (await torrentFiles('S01-S02.2160p.WEB-DL.H265-SLOW'))
        .filter((f) => f.priority > 0)
        .map((f) => f.name.split('/').slice(1).join('/').slice(0, 28))
    const name = (n) => `Season 2/Night.Harbor.S02E0${n}`
    await until('only three files', async () => (await chosen()).length === 3)
    assert.deepEqual((await chosen()).toSorted(), [4, 5, 6].map(name))
    await until('progress', async () => (await report(four))?.detail?.progress > 0)
    await cancel(four)
    assert.deepEqual((await chosen()).toSorted(), [5, 6].map(name))
    assert.equal(await report(four), undefined)
    const { group } = await report(five)
    assert.equal(group.title, 'Night Harbor · Seasons 1–2')
    await api('POST', `/fetchers/${id}/cancel`, { group: group.id })
    assert.deepEqual([await report(five), await report(six)], [undefined, undefined])
    assert.deepEqual(await chosen(), [])
    step('only the chosen files download; one is cancelled, then the whole pack')

    await pickPack('-SHORT', get([five, six]))
    await Promise.all([reportIs(five, 'complete'), reportIs(six, 'failed', /Not in this pack/)])
    step('a pack without one of the episodes brings the other')

    // Those it has: S02E01 by itself, and S02E02 and E03 in one file.
    const { entries } = await api('GET', `/series/${seriesId}/episodes`)
    const had = entries
      .filter((e) => e.number?.season === 2 && e.number.number <= 3)
      .map((e) => ({ item_id: e.id ?? e.item_id, title: e.title }))
    assert.equal(had.length, 3)
    await pickPack('H264-PACK', [...get([four, six]), ...get(had, true)])
    await Promise.all([four, six, ...had].map((e) => reportIs(e, 'complete')))
    assert.equal((await torrentFiles('H264-PACK')).filter((f) => f.priority > 0).length, 5)
    const filesOf = async (item) => {
      const { files } = await api('GET', `/items/${item.item_id}`)
      return files.filter((f) => f.status === 'present').map((f) => f.relative_path)
    }
    assert.equal((await filesOf(had[0])).length, 1)
    // The file with both goes once both are replaced.
    assert.equal((await filesOf(had[1])).length, 1)
    assert.equal((await filesOf(had[2])).length, 1)
    const left = (await api('GET', '/wanted?limit=1000')).items
    assert.ok(!left.some((i) => missing.some((m) => m.item_id === i.item_id)))
    step('a pack brings what’s missing and replaces what was asked to be')

    // The plugin's own setting is off, so only the choice can delete the old file.
    // Another resolution each time: the mock's files are the same otherwise, and
    // the server refuses one that it has.
    const only = async (ending, count) => {
      const files = await filesOf(four)
      return files.length === count && files.some((f) => f.includes(ending))
    }
    await pick(four, '720p.HDTV.x264-MOCK', true)
    await until('only the new file', () => only('720p.HDTV.x264-MOCK', 1))
    await reportIs(four, 'complete')
    await pick(four, 'S02E04.1080p.WEB-DL.H264-MOCK', false)
    await until('both files', () => only('1080p.WEB-DL.H264-MOCK', 2))
    await reportIs(four, 'complete')
    step('for a single episode, the old files are kept or deleted as chosen')
  }
  // All of them to the end, so that one failure doesn't hide another.
  const parts = [failing(), waiting(), imported(first, 'WEB-DL.H264-MOCK'), packs()]
  const broken = (await Promise.allSettled(parts)).filter((r) => r.status === 'rejected')
  if (broken.length > 0) {
    throw new Error(broken.map((r) => r.reason.stack).join('\n'))
  }
  // By itself, so that it isn't done yet when the plugin is killed.
  await slowly()

  plugin.kill('SIGKILL')
  const before = (await report(bunny)).detail.progress
  await sleep(1000)
  startPlugin()
  await until('progress after a restart', async () => {
    const now = await report(bunny)
    return now?.state === 'active' && now.detail?.progress > before
  })
  step('a download goes on after the plugin was killed')
  await cancel(bunny)
  assert.equal(await report(bunny), undefined)
  const left = (await torrents()).map((t) => t.name)
  assert.equal(left.length, 6, `left in qBittorrent: ${left}`)
  step('cancel removed the torrent and the report; the imported ones go on seeding')

  for (const key of [settings.prowlarr_api_key, settings.qbittorrent_api_key]) {
    assert.ok(!output.includes(key), 'a key is in the log or an answer')
  }
  assert.ok(!output.includes(process.env.CABINET_PLUGIN_TOKEN), 'the token is in the log')
  step('no key in the log or in anything the server answered')
}

try {
  await main()
  step('all good')
  process.exit(0)
} catch (e) {
  console.error(`e2e: ${e.stack}`)
  process.exit(1)
}
