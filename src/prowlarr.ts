import { readJson, request, StatusError } from './http.ts'
import { GONE, OTHER, PluginError, UNREACHABLE } from './protocol.ts'
import { readMagnet, readTorrent, type Torrent } from './torrent.ts'

const NAME = 'Prowlarr'
const MAX_TORRENT = 20 * 1024 * 1024

export interface Service {
  url: string
  key: string
}

export interface Indexer {
  id: number
  name: string
  enable: boolean
  protocol: string
}

/** A search result. Its download links have Prowlarr's API key in them. */
export interface Release {
  title: string
  size: number
  indexer: string
  infoUrl?: string | null
  infoHash?: string | null
  downloadUrl?: string | null
  magnetUrl?: string | null
  publishDate?: string | null
  seeders?: number | null
  protocol: string
  imdbId?: number
  tmdbId?: number
  tvdbId?: number
}

async function get<T>(
  { url, key }: Service,
  path: string,
  timeout: number,
  signal?: AbortSignal,
): Promise<T> {
  const response = await request(NAME, `${url}/api/v1${path}`, {
    headers: { 'x-api-key': key, accept: 'application/json' },
    timeout,
    signal: signal ?? null,
  })
  return readJson<T>(NAME, response)
}

export async function check(at: Service) {
  try {
    const status = await get<{ appName?: string }>(at, '/system/status', 7000)
    return status?.appName === 'Prowlarr'
      ? null
      : { url: `This is ${status?.appName ?? 'something else'}, not Prowlarr.` }
  } catch (e) {
    if (e instanceof StatusError && e.status === 401) {
      return { key: 'Prowlarr says this key is wrong.' }
    }
    throw e
  }
}

export async function torrentIndexers(at: Service, signal: AbortSignal): Promise<Indexer[]> {
  const all = await get<Indexer[]>(at, '/indexer', 10_000, signal)
  return all.filter((i) => i.enable && i.protocol === 'torrent')
}

export interface Query {
  type: 'movie' | 'tvsearch' | 'search'
  query: string
  category: number
}

export async function search(
  at: Service,
  indexer: Indexer,
  { type, query, category }: Query,
  signal: AbortSignal,
): Promise<Release[]> {
  const params = new URLSearchParams({
    type,
    query,
    categories: String(category),
    indexerIds: String(indexer.id),
  })
  const found = await get<Release[]>(at, `/search?${params}`, 60_000, signal)
  return found.filter((r) => r.protocol === 'torrent' && (r.downloadUrl || r.magnetUrl))
}

/**
 * Gets the torrent of a release. Prowlarr answers with the file, or sends on
 * to a magnet address or the indexer's own.
 */
export async function getTorrent(release: Release): Promise<Torrent> {
  let url = (release.downloadUrl || release.magnetUrl) ?? ''
  for (let hops = 0; hops < 6; hops++) {
    if (url.startsWith('magnet:')) {
      const torrent = readMagnet(url)
      if (!torrent) {
        break
      }
      return torrent
    }
    if (!/^https?:/.test(url)) {
      break
    }
    const response = await requestTorrent(url)
    const location = response.headers.get('location')
    if (response.status >= 300 && location) {
      await response.body?.cancel()
      url = URL.canParse(location, url) ? new URL(location, url).href : ''
      continue
    }
    const torrent = readTorrent(await readBytes(response))
    if (!torrent) {
      break
    }
    return torrent
  }
  throw new PluginError(OTHER, 'What the indexer sent isn’t a torrent.')
}

async function requestTorrent(url: string) {
  try {
    return await request('The indexer', url, { redirect: 'manual', timeout: 60_000 })
  } catch (e) {
    if (e instanceof StatusError && (e.status === 404 || e.status === 410)) {
      throw new PluginError(GONE, 'The indexer doesn’t have this torrent any more.')
    }
    if (e instanceof StatusError && e.status === 429) {
      throw new PluginError(OTHER, 'The indexer’s download limit is reached. Try again later.')
    }
    throw e
  }
}

async function readBytes(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > MAX_TORRENT) {
        return new Uint8Array()
      }
      chunks.push(chunk)
    }
  } catch {
    throw new PluginError(UNREACHABLE, 'The indexer stopped answering.')
  }
  return Buffer.concat(chunks)
}
