#!/usr/bin/env node
// Runs a throwaway Media Cabinet with this plugin added to it and titles to
// search for. It's Media Cabinet's own test server, on another port. See
// docs/development.md.
//
//   scripts/dev-server.mjs                   run until Ctrl-C; start the plugin yourself
//   scripts/dev-server.mjs -- <command>      also run the plugin; Enter restarts it
//
//   --keep      keep the previous run's database and files
//   --no-web    don't build the web UI
//   --once      stop when the command does, with its exit code
//
//   MEDIA_CABINET_DIR   Media Cabinet's source; ../media_cabinet
//   CABINET_TEST_PORT   8531; the stand-in for TMDB gets the next one

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { constants as os } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const NAME = 'Prowlarr'
/** Big Buck Bunny, Sintel and Tears of Steel: real titles, free to share. */
const MOVIES = ['10378', '45745', '133701']
/** An invented series with episodes missing. */
const SERIES = 'Night Harbor'

const script = fileURLToPath(import.meta.url)
const root = join(dirname(script), '..')
const cabinet = resolve(process.env.MEDIA_CABINET_DIR ?? join(root, '../media_cabinet'))
const port = Number(process.env.CABINET_TEST_PORT ?? 8531)
const data = join(root, 'dev-data')
/** The plugin's settings, filled in on each run. */
const settingsFile = join(data, 'settings.json')
/** The address and token, for starting the plugin from elsewhere. */
const envFile = join(data, 'plugin.env')
/** Where the plugin keeps its jobs. They go with the server's run, as item IDs are used again. */
const pluginData = join(data, `plugin-${port}`)

const step = (text) => console.log(`dev-server: ${text}`)

/** Ends the way a shell reports it: 128 and the signal's number. */
const exitCode = (code, signal) => code ?? 128 + (os.signals[signal] ?? 0)

// ── Starting the server ─────────────────────────────────────────────────────

function outer() {
  const args = process.argv.slice(2)
  const split = args.indexOf('--')
  const flags = split < 0 ? args : args.slice(0, split)
  const command = split < 0 ? [] : args.slice(split + 1)
  if (
    flags.some((f) => !['--keep', '--no-web', '--once'].includes(f)) ||
    (split >= 0 && command.length === 0)
  ) {
    console.error('usage: dev-server.mjs [--keep] [--no-web] [--once] [-- command...]')
    process.exit(2)
  }
  const testServer = join(cabinet, 'scripts/test-server.mjs')
  if (!existsSync(testServer)) {
    console.error(`dev-server: no Media Cabinet in ${cabinet}; set MEDIA_CABINET_DIR`)
    process.exit(2)
  }
  if (!flags.includes('--keep')) {
    rmSync(pluginData, { recursive: true, force: true })
  }
  // It runs this script again, once the server is ready.
  const child = spawn(
    process.execPath,
    [
      testServer,
      ...flags.filter((f) => f !== '--once'),
      '--',
      process.execPath,
      script,
      ...command,
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        CABINET_TEST_PORT: port,
        DEV_SERVER_INNER: flags.includes('--once') ? 'once' : '1',
      },
    },
  )
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal))
  }
  child.once('exit', (code, signal) => process.exit(exitCode(code, signal)))
}

// ── Setting it up ───────────────────────────────────────────────────────────

const url = process.env.CABINET_TEST_SERVER
let cookie = ''

async function api(method, path, body) {
  const response = await fetch(`${url}/api${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${response.status}: ${text}`)
  }
  for (const set of response.headers.getSetCookie()) {
    cookie = set.split(';')[0]
  }
  return text ? JSON.parse(text) : null
}

/** Adds the plugin, or with --keep gives the one that's there a new token. */
async function addPlugin() {
  const had = (await api('GET', '/plugins')).find((p) => p.name === NAME)
  const { plugin, token } = had
    ? await api('POST', `/plugins/${had.id}/token`)
    : await api('POST', '/plugins', { name: NAME })
  return { id: plugin.id, token }
}

/** A library with the movies but none of their files, and a series to complete. */
async function addWanted() {
  const name = 'Wanted movies'
  if ((await api('GET', '/libraries')).some((l) => l.name === name)) {
    return
  }
  // In the run's folder, so it goes when the run does.
  const folder = join(cabinet, 'data-test', `run-${port}`, 'wanted-movies')
  mkdirSync(folder, { recursive: true })
  const { id } = await api('POST', '/libraries', { name, kind: 'movies' })
  await api('POST', `/libraries/${id}/roots`, {
    path: folder,
    read_only: false,
    new_items: true,
    layout_template: '{movie} ({year})/{filename}',
  })
  for (const movie of MOVIES) {
    await api('POST', '/movies', { provider_id: movie, library_id: id, monitored: true })
  }
  const series = (await api('GET', '/series')).find((s) => s.title === SERIES)
  if (series) {
    await api('PUT', `/items/${series.id}/monitoring`, { mode: 'all' })
  }
}

/** Fills in settings.json once the plugin connects, as Set up in Manage does. */
async function fillSettings(id) {
  if (!existsSync(settingsFile)) {
    return
  }
  for (;;) {
    const plugin = (await api('GET', '/plugins')).find((p) => p.id === id)
    if (plugin?.connected) {
      const settings = JSON.parse(readFileSync(settingsFile, 'utf8'))
      const { saved, errors } = await api('PUT', `/plugins/${id}/settings`, { settings })
      step(saved ? 'settings filled in' : `settings refused: ${JSON.stringify(errors)}`)
      return
    }
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** Runs the plugin, and again on Enter. The server stays up when it stops. */
function runPlugin(command, env, once) {
  let child = null
  let again = false
  const start = () => {
    again = false
    child = spawn(command[0], command.slice(1), {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, ...env },
    })
    const ended = (why, code) => {
      if (!child) {
        return
      }
      child = null
      if (once) {
        process.exit(code)
      } else if (again) {
        start()
      } else {
        step(`the plugin ${why}; Enter starts it again`)
      }
    }
    child.once('error', (e) => ended(`couldn't start: ${e.message}`, 1))
    child.once('exit', (code, signal) => ended(`stopped (${signal ?? code})`, exitCode(code, signal)))
  }
  start()
  createInterface({ input: process.stdin }).on('line', () => {
    if (child) {
      again = true
      child.kill('SIGTERM')
    } else {
      start()
    }
  })
  return () => child?.kill('SIGTERM')
}

async function inner(once) {
  const command = process.argv.slice(2)
  let stopPlugin = () => {}
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      stopPlugin()
      process.exit(exitCode(null, signal))
    })
  }
  await api('POST', '/auth/login', {
    name: process.env.CABINET_TEST_NAME,
    password: process.env.CABINET_TEST_PASSWORD,
  })
  await addWanted()
  const { id, token } = await addPlugin()
  const env = { CABINET_URL: url, CABINET_PLUGIN_TOKEN: token, PLUGIN_DATA_DIR: pluginData }
  mkdirSync(data, { recursive: true })
  writeFileSync(
    envFile,
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(''),
    { mode: 0o600 },
  )
  step(`Find is on ${url}/manage/wanted; the plugin is in ${url}/manage/integrations`)
  if (command.length > 0) {
    step(`starting the plugin: ${command.join(' ')}; Enter restarts it, Ctrl-C stops everything`)
    stopPlugin = runPlugin(command, env, once)
  } else {
    step(`start the plugin with the variables in ${envFile}; Ctrl-C stops the server`)
    // Something to wait for, so that the server stays up.
    setInterval(() => {}, 1 << 30)
  }
  await fillSettings(id)
}

if (process.env.DEV_SERVER_INNER) {
  const once = process.env.DEV_SERVER_INNER === 'once'
  delete process.env.DEV_SERVER_INNER
  try {
    await inner(once)
  } catch (e) {
    console.error(`dev-server: ${e.message}`)
    process.exit(1)
  }
} else {
  outer()
}
