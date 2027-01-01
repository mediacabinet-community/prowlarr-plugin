#!/usr/bin/env node
// A throwaway Prowlarr and qBittorrent, with a mock indexer and torrents that
// really download. See docs/development.md.
//
//   scripts/dev-stack.mjs up                 start from scratch, and leave it running
//   scripts/dev-stack.mjs down               stop it and delete everything in it
//   scripts/dev-stack.mjs check              search and download, to see that it works
//   scripts/dev-stack.mjs test               up, the plugin's end-to-end test (scripts/e2e.mjs), down
//   scripts/dev-stack.mjs run [-- command]   up, dev-server.mjs with the command, down
//
//   --slow      (up, run) also add an indexer that takes 40 s to search
//   --no-web, --keep   (run) for dev-server.mjs

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { constants as os } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const data = join(root, 'dev-data')
const stack = join(data, 'stack')
const downloads = join(stack, 'downloads')
const settingsFile = join(data, 'settings.json')

// After dev-server.mjs's 8531 and 8532. The keys are for this stack only.
const env = {
  STACK_DIR: stack,
  DEV_UID: String(process.getuid()),
  DEV_GID: String(process.getgid()),
  PROWLARR_PORT: '8533',
  QBITTORRENT_PORT: '8534',
  INDEXER_PORT: '8535',
  PROWLARR_KEY: 'devdevdevdevdevdevdevdevdevdevde',
  QBITTORRENT_KEY: 'qbt_devdevdevdevdevdevdevdevdevd',
}
const prowlarr = `http://127.0.0.1:${env.PROWLARR_PORT}`
const qbittorrent = `http://127.0.0.1:${env.QBITTORRENT_PORT}`
const indexer = `http://127.0.0.1:${env.INDEXER_PORT}`

const step = (text) => console.log(`dev-stack: ${text}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function command(name, args) {
  const { status, error } = spawnSync(name, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
  if (error || status !== 0) {
    throw new Error(`${name} ${error ? `couldn't start: ${error.message}` : `failed (${status})`}`)
  }
}

const compose = (...args) =>
  command('docker', ['compose', '-f', join(root, 'dev/compose.yaml'), ...args])

async function request(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000), ...options })
  if (!response.ok) {
    throw new Error(`${new URL(url).pathname} answered ${response.status}: ${(await response.text()).slice(0, 500)}`)
  }
  return response
}

const prowlarrApi = async (path, body) => {
  const response = await request(`${prowlarr}/api/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': env.PROWLARR_KEY, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  return response.json()
}

const qbittorrentApi = (path, body) =>
  request(`${qbittorrent}/api/v2${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${env.QBITTORRENT_KEY}` },
    body,
  })

/** Set by Ctrl-C in `run`, which still has to clean up. */
let stopping = false

/** Tries until it works, or the time is up. */
async function until(what, attempt, seconds = 90) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    if (stopping) {
      throw new Error('stopped')
    }
    try {
      return await attempt()
    } catch (e) {
      if (Date.now() > end) {
        throw new Error(`${what} didn't work in time: ${e.message}`)
      }
      await sleep(1000)
    }
  }
}

// ── Up and down ─────────────────────────────────────────────────────────────

/** Videos to put in the torrents, made once. Noise keeps them from being tiny. */
function makeClips() {
  const clips = join(stack, 'clips')
  mkdirSync(clips, { recursive: true })
  // Name, size, and bit rate: 1 to 25 MB for 20 seconds.
  const sizes = [
    ['480', '854x480', '500k'],
    ['720', '1280x720', '1500k'],
    ['1080', '1920x1080', '3000k'],
    ['2160', '3840x2160', '10000k'],
  ]
  for (const [name, size, rate] of sizes) {
    const path = join(clips, `${name}.mkv`)
    if (existsSync(path)) {
      continue
    }
    step(`making a ${name}p video`)
    const part = join(clips, `${name}.part`)
    command('ffmpeg', [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24,noise=alls=20:allf=t`],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '20', '-c:v', 'libx264'],
      ...['-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', rate, '-maxrate', rate, '-bufsize', rate],
      ...['-c:a', 'aac', '-f', 'matroska', part],
    ])
    command('mv', [part, path])
  }
  writeFileSync(join(clips, 'release.nfo'), 'A made-up release.\n')
}

function down() {
  compose('down', '--volumes', '--remove-orphans', '--timeout', '3')
  // The videos stay, as they take a while to make.
  for (const folder of ['qbittorrent', 'downloads']) {
    rmSync(join(stack, folder), { recursive: true, force: true })
  }
}

function writeQbittorrentConfig() {
  const folder = join(stack, 'qbittorrent/qBittorrent')
  mkdirSync(folder, { recursive: true })
  mkdirSync(downloads, { recursive: true })
  // Only web seeds are needed, so it has no reason to look for peers. Its web
  // page needs no sign-in; the port is only open on this machine.
  const config = `[BitTorrent]
Session\\DHTEnabled=false
Session\\DefaultSavePath=/downloads
Session\\LSDEnabled=false
Session\\PeXEnabled=false

[LegalNotice]
Accepted=true

[Preferences]
WebUI\\APIKey=${env.QBITTORRENT_KEY}
WebUI\\AuthSubnetWhitelist=0.0.0.0/0
WebUI\\AuthSubnetWhitelistEnabled=true
`
  writeFileSync(join(folder, 'qBittorrent.conf'), config)
}

async function addIndexer(name, path) {
  const schema = (await prowlarrApi('/indexer/schema')).find((s) => s.implementation === 'Torznab')
  if (!schema) {
    throw new Error('Prowlarr has no Torznab indexer type')
  }
  const values = { baseUrl: `http://indexer:${env.INDEXER_PORT}${path}`, apiPath: '/api' }
  await prowlarrApi('/indexer', {
    ...schema,
    name,
    enable: true,
    appProfileId: 1,
    fields: schema.fields.map((f) => (f.name in values ? { ...f, value: values[f.name] } : f)),
  })
}

/** For dev-server.mjs to give the plugin. Never replaces other settings. */
function writeSettings() {
  const settings = {
    prowlarr_url: prowlarr,
    prowlarr_api_key: env.PROWLARR_KEY,
    qbittorrent_url: qbittorrent,
    qbittorrent_api_key: env.QBITTORRENT_KEY,
    path_from: '/downloads',
    path_to: downloads,
  }
  if (!existsSync(settingsFile)) {
    writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
  } else if (!isDeepStrictEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), settings)) {
    step(`left ${settingsFile} alone, as it has other settings: the plugin won't use this stack`)
  }
}

async function up(slow) {
  makeClips()
  down()
  writeQbittorrentConfig()
  compose('up', '--detach', '--quiet-pull')
  step('waiting for them to start')
  await until('The mock indexer', () => request(`${indexer}/releases`))
  await until('Prowlarr', () => prowlarrApi('/system/status'))
  await until('qBittorrent', () => qbittorrentApi('/app/version'))
  await addIndexer('Mock', '')
  if (slow) {
    await addIndexer('Mock, slow', '/slow')
  }
  writeSettings()
  step(`Prowlarr ${prowlarr}, qBittorrent ${qbittorrent}, mock indexer ${indexer}`)
}

// ── Check ───────────────────────────────────────────────────────────────────

const SINTEL = 'Sintel.2010.1080p.BluRay.x264-MOCK'
const BUNNY = 'Big.Buck.Bunny.2008.1080p.BluRay.x264-MOCK'
const SLOW = 'Big.Buck.Bunny.2008.2160p.WEB-DL.H265-SLOW'

/** Goes the way the plugin will: Prowlarr, its link, qBittorrent, the file. */
async function check() {
  const wrong = await fetch(`${qbittorrent}/api/v2/app/version`, {
    headers: { authorization: `Bearer qbt_${'x'.repeat(28)}` },
  })
  if (wrong.ok) {
    throw new Error('qBittorrent accepts a wrong key')
  }
  step(`qBittorrent answers ${wrong.status} to a wrong key`)

  // Only the first indexer, as the slow one would hold this up.
  const mock = (await prowlarrApi('/indexer')).find((i) => i.name === 'Mock')
  const search = (query, type) =>
    prowlarrApi(`/search?${new URLSearchParams({ query, type, indexerIds: mock.id })}`)
  const found = (
    await Promise.all([
      search('Sintel 2010', 'movie'),
      search('Big Buck Bunny 2008', 'movie'),
      search('Night Harbor S02E04', 'tvsearch'),
    ])
  ).flat()
  step(`Prowlarr found ${found.length} releases`)
  const release = (name) => {
    const one = found.find((r) => r.title === name)
    if (!one) {
      throw new Error(`${name} isn't among ${found.map((r) => r.title).join(', ')}`)
    }
    return one
  }
  release('Night.Harbor.S02E04.1080p.WEB-DL.H264-MOCK')

  const magnet = release('Sintel.2010.480p.DVDRip-MAGNET')
  const { status, headers } = await fetch(magnet.downloadUrl, { redirect: 'manual' })
  if (!headers.get('location')?.startsWith('magnet:')) {
    throw new Error(`the magnet release gave ${status} without a magnet address`)
  }
  step('a magnet release redirects to its magnet address')

  // A torrent of a folder, one of a single file, and one that takes a while.
  await Promise.all([
    download(release(SINTEL), `${SINTEL}/${SINTEL}.mkv`),
    download(release(BUNNY), `${BUNNY}.mkv`),
    downloadSlowly(release(SLOW)),
  ])
  step('all good')
}

async function torrentState(hash) {
  const [state] = await (await qbittorrentApi(`/torrents/info?hashes=${hash}`)).json()
  return state
}

const remove = (hash) =>
  qbittorrentApi('/torrents/delete', new URLSearchParams({ hashes: hash, deleteFiles: 'true' }))

async function add(release) {
  const hash = release.infoHash.toLowerCase()
  // Left by a check that failed.
  await remove(hash)
  const form = new FormData()
  form.append('torrents', await (await request(release.downloadUrl)).blob(), 'check.torrent')
  const { added_torrent_ids: ids } = await (await qbittorrentApi('/torrents/add', form)).json()
  if (ids[0] !== hash) {
    throw new Error(`qBittorrent added ${ids[0]}, not ${hash}`)
  }
  return hash
}

/** `file` is the video in it, which is a copy of the 1080p clip. */
async function download(release, file) {
  const hash = await add(release)
  await until(
    release.title,
    async () => {
      const state = await torrentState(hash)
      if (state?.progress !== 1) {
        throw new Error(`${state?.state} at ${state?.progress}`)
      }
    },
    30,
  )
  if (!readFileSync(join(downloads, file)).equals(readFileSync(join(stack, 'clips/1080.mkv')))) {
    throw new Error(`${file} differs from what was sent`)
  }
  step(`downloaded ${file}`)
  await remove(hash)
}

async function downloadSlowly(release) {
  const hash = await add(release)
  await until(
    release.title,
    async () => {
      const { state, progress } = await torrentState(hash)
      if (progress === 0) {
        throw new Error(`${state} at 0`)
      }
      if (progress === 1) {
        throw new Error('finished at once')
      }
      step(`the slow one is at ${Math.round(progress * 100)}%`)
    },
    30,
  )
  await remove(hash)
}

// ── Run ─────────────────────────────────────────────────────────────────────

/** Ends with the server; Ctrl-C reaches it too, so here it's only waited for. */
function devServer(args, more = {}) {
  const child = spawn(process.execPath, [join(root, 'scripts/dev-server.mjs'), ...args], {
    stdio: 'inherit',
    env: { ...process.env, ...more },
  })
  process.on('SIGTERM', () => child.kill('SIGTERM'))
  return new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve(code ?? 128 + (os.signals[signal] ?? 0)))
  })
}

const args = process.argv.slice(2)
const split = args.indexOf('--')
const [action, ...flags] = split < 0 ? args : args.slice(0, split)
const plugin = split < 0 ? [] : args.slice(split)
const allowed = { up: ['--slow'], down: [], check: [], run: ['--slow', '--no-web', '--keep'], test: [] }[action]
if (!allowed || flags.some((f) => !allowed.includes(f)) || (split >= 0 && action !== 'run')) {
  console.error('usage: dev-stack.mjs up [--slow] | down | check | test | run [--slow] [--no-web] [--keep] [-- command...]')
  process.exit(2)
}

try {
  if (action === 'up') {
    await up(flags.includes('--slow'))
  } else if (action === 'down') {
    down()
  } else if (action === 'check') {
    await check()
  } else {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => {
        stopping = true
      })
    }
    try {
      await up(flags.includes('--slow'))
      if (stopping) {
        throw new Error('stopped')
      }
      if (action === 'test') {
        // On a port of its own, so it doesn't clear what `run` made.
        const e2e = ['--no-web', '--once', '--', process.execPath, join(root, 'scripts/e2e.mjs')]
        process.exitCode = await devServer(e2e, { CABINET_TEST_PORT: '8551' })
      } else {
        process.exitCode = await devServer([...flags.filter((f) => f !== '--slow'), ...plugin])
      }
    } finally {
      down()
    }
  }
} catch (e) {
  console.error(`dev-stack: ${e.message}`)
  process.exitCode = 1
}
