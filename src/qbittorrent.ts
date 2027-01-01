import { readJson, request, StatusError } from './http.ts'
import type { File } from './files.ts'
import { OTHER, PluginError } from './protocol.ts'
import type { Service } from './prowlarr.ts'
import type { Torrent } from './torrent.ts'

const NAME = 'qBittorrent'
/** Below the server's own limit of 10 seconds, for a cancel. */
const TIMEOUT = 7000

export interface TorrentInfo {
  hash: string
  state: string
  progress: number
  amount_left: number
  num_seeds: number
  category: string
  save_path: string
  /** Where unfinished torrents are kept, if that's another folder. */
  download_path?: string
}

export interface TorrentFile extends File {
  /** Its number in the torrent. */
  index: number
  progress: number
  /** 0 is "don't download". */
  priority: number
}

async function call({ url, key }: Service, path: string, body?: URLSearchParams | FormData) {
  try {
    return await request(NAME, `${url}/api/v2${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${key}` },
      body: body ?? null,
      timeout: TIMEOUT,
    })
  } catch (e) {
    if (e instanceof StatusError && (e.status === 401 || e.status === 403)) {
      throw new PluginError(OTHER, 'qBittorrent refuses the API key in the settings.')
    }
    throw e
  }
}

export async function check({ url, key }: Service) {
  let version: string
  try {
    const response = await request(NAME, `${url}/api/v2/app/version`, {
      headers: { authorization: `Bearer ${key}` },
      timeout: TIMEOUT,
    })
    version = await response.text()
  } catch (e) {
    if (e instanceof StatusError && (e.status === 401 || e.status === 403)) {
      return { key: 'qBittorrent refuses this key. It has to be version 5.2 or newer.' }
    }
    throw e
  }
  const [, major, minor] = /^v(\d+)\.(\d+)/.exec(version) ?? []
  if (!major) {
    return { url: 'What’s at that address doesn’t look like qBittorrent.' }
  }
  if (Number(major) < 5 || (Number(major) === 5 && Number(minor) < 2)) {
    return { url: `This is qBittorrent ${version.trim()}. It has to be 5.2 or newer.` }
  }
  return null
}

export async function list(at: Service, hashes: string[]): Promise<TorrentInfo[]> {
  if (hashes.length === 0) {
    return []
  }
  const params = new URLSearchParams({ hashes: hashes.join('|') })
  return readJson(NAME, await call(at, '/torrents/info', params))
}

/** With `waits`, nothing is downloaded until `choose` and `start`. */
export async function add(at: Service, torrent: Torrent, category: string, waits = false) {
  const form = new FormData()
  if ('magnet' in torrent) {
    form.append('urls', torrent.magnet)
  } else {
    form.append('torrents', new Blob([Buffer.from(torrent.bytes)]), 'release.torrent')
  }
  // A magnet address has to run to get its list of files.
  form.append('stopped', String(waits && !('magnet' in torrent)))
  if (waits && 'magnet' in torrent) {
    form.append('stopCondition', 'MetadataReceived')
  }
  if (category) {
    form.append('category', category)
  }
  try {
    await call(at, '/torrents/add', form)
  } catch (e) {
    if (e instanceof StatusError) {
      throw new PluginError(OTHER, 'qBittorrent didn’t accept the torrent.')
    }
    throw e
  }
}

export async function files(at: Service, hash: string): Promise<TorrentFile[]> {
  const found = await readJson<(Omit<TorrentFile, 'path'> & { name: string })[]>(
    NAME,
    await call(at, `/torrents/files?${new URLSearchParams({ hash })}`),
  )
  return found.map(({ name, ...rest }) => ({ ...rest, path: name }))
}

/** Sets which files to download: 1 to get them, 0 not to. */
export async function choose(at: Service, hash: string, files: number[], priority: 0 | 1) {
  if (files.length > 0) {
    const params = { hash, id: files.join('|'), priority: String(priority) }
    await call(at, '/torrents/filePrio', new URLSearchParams(params))
  }
}

export async function start(at: Service, hash: string) {
  await call(at, '/torrents/start', new URLSearchParams({ hashes: hash }))
}

/** Removes a torrent and what it downloaded. */
export async function remove(at: Service, hash: string) {
  await call(at, '/torrents/delete', new URLSearchParams({ hashes: hash, deleteFiles: 'true' }))
}
