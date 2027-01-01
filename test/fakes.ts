// Stand-ins for Prowlarr, qBittorrent and Media Cabinet, on one HTTP server.

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import type { Release } from '../src/prowlarr.ts'
import type { Report } from '../src/protocol.ts'
import type { TorrentFile, TorrentInfo } from '../src/qbittorrent.ts'
import type { Settings } from '../src/settings.ts'

export const PROWLARR_KEY = 'prowlarr-key-0123456789'
export const QBITTORRENT_KEY = 'qbt_key-0123456789'

export class Fakes {
  url = ''
  indexers = [{ id: 1, name: 'One', enable: true, protocol: 'torrent' }]
  /** By indexer: its releases, an error status, or `never` to not answer. */
  results: Record<number, Release[] | number | 'never'> = {}
  queries: URLSearchParams[] = []
  /** The file in each torrent, or those in its folder, by the ID in its download link. */
  files: Record<string, string | string[]> = {}
  /** Whether download links lead to a magnet address instead. */
  isMagnet = false
  /** What's in qBittorrent. Null while it's away. */
  torrents: Map<string, TorrentInfo & { files: TorrentFile[] }> | null = new Map()
  added = 0
  removed: string[] = []
  /** Every report, and null for a removed one. */
  reports: (Report | null)[] = []
  /** The same, with the item each is on. */
  byItem: [number, Report | null][] = []
  imports: Record<string, unknown>[] = []
  /** Answers to imports in turn, then 200. `drop` closes the connection. */
  importAnswers: (number | 'drop')[] = []

  release(title: string, more: Partial<Release> = {}): Release {
    const id = String(Object.keys(this.files).length + 1)
    this.files[id] = `${title}.mkv`
    return {
      title,
      size: 1000,
      indexer: 'One',
      protocol: 'torrent',
      seeders: 5,
      infoUrl: `https://indexer.example/details/${id}`,
      downloadUrl: `${this.url}/1/download?apikey=${PROWLARR_KEY}&link=${id}`,
      publishDate: new Date(Date.now() - 3 * 86400_000).toISOString(),
      ...more,
    }
  }

  settings(more: Partial<Settings> = {}): Settings {
    return {
      prowlarr: { url: this.url, key: PROWLARR_KEY },
      qbittorrent: { url: this.url, key: QBITTORRENT_KEY },
      category: 'media-cabinet',
      pathFrom: '/downloads',
      pathTo: '/data/torrents',
      replace: false,
      ...more,
    }
  }

  /** Changes the only torrent there. */
  set(changes: Partial<TorrentInfo>) {
    Object.assign([...this.torrents!.values()][0]!, changes)
  }

  finish() {
    this.set({ state: 'stalledUP', progress: 1, amount_left: 0 })
    for (const file of this.torrent().files) {
      if (file.priority > 0) {
        file.progress = 1
      }
    }
  }

  torrent() {
    return [...this.torrents!.values()][0]!
  }

  /** The files it was told to get. */
  chosen() {
    return this.torrent().files.flatMap((f) => (f.priority > 0 ? [f.path.split('/').at(-1)] : []))
  }

  /** The last report on an item, or `removed`. */
  on(item: number) {
    const last = this.byItem.findLast(([id]) => id === item)
    return last && (last[1] ?? 'removed')
  }

  async handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url!, this.url)
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks)
    const json = (status: number, value: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))

    if (url.pathname.startsWith('/api/v1/')) {
      if (request.headers['x-api-key'] !== PROWLARR_KEY) {
        json(401, {})
      } else if (url.pathname === '/api/v1/system/status') {
        json(200, { appName: 'Prowlarr' })
      } else if (url.pathname === '/api/v1/indexer') {
        json(200, this.indexers)
      } else {
        this.queries.push(url.searchParams)
        const found = this.results[Number(url.searchParams.get('indexerIds'))] ?? []
        if (found !== 'never') {
          json(typeof found === 'number' ? found : 200, found)
        }
      }
    } else if (url.pathname === '/1/download') {
      const name = this.files[url.searchParams.get('link')!]
      if (name && this.isMagnet) {
        const location = `magnet:?xt=urn:btih:${torrentFor(name).hash}`
        response.writeHead(301, { location }).end()
      } else if (name) {
        response.end(torrentFor(name).bytes)
      } else {
        response.writeHead(410).end('<error/>')
      }
    } else if (url.pathname.startsWith('/api/v2/')) {
      this.#qbittorrent(url, request, response, body, json)
    } else if (url.pathname === '/api/imports') {
      this.imports.push(JSON.parse(body.toString()))
      const answer = this.importAnswers.shift() ?? 200
      if (answer === 'drop') {
        response.destroy()
      } else {
        json(answer, answer === 200 ? { path: 'x.mkv' } : { error: `error ${answer}` })
      }
    } else {
      const report = request.method === 'DELETE' ? null : JSON.parse(body.toString())
      this.reports.push(report)
      this.byItem.push([Number(url.pathname.split('/')[3]), report])
      response.writeHead(204).end()
    }
  }

  #qbittorrent(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    body: Buffer,
    json: (status: number, value: unknown) => void,
  ) {
    if (!this.torrents) {
      response.destroy()
      return
    }
    if (request.headers.authorization !== `Bearer ${QBITTORRENT_KEY}`) {
      json(403, {})
      return
    }
    const path = url.pathname.slice('/api/v2'.length)
    if (path === '/app/version') {
      response.end('v5.3.0')
    } else if (path === '/torrents/info') {
      const hashes = new URLSearchParams(body.toString()).get('hashes')!.split('|')
      json(200, [...this.torrents.values()].filter((t) => hashes.includes(t.hash)))
    } else if (path === '/torrents/files') {
      const torrent = this.torrents.get(url.searchParams.get('hash')!)
      const isListed = torrent!.state !== 'metaDL'
      json(200, isListed ? torrent!.files.map(({ path: name, ...f }) => ({ name, ...f })) : [])
    } else if (path === '/torrents/filePrio') {
      const params = new URLSearchParams(body.toString())
      for (const index of params.get('id')!.split('|')) {
        const file = this.torrents.get(params.get('hash')!)!.files[Number(index)]!
        file.priority = Number(params.get('priority'))
      }
      response.end()
    } else if (path === '/torrents/start') {
      this.torrents.get(new URLSearchParams(body.toString()).get('hashes')!)!.state = 'downloading'
      response.end()
    } else if (path === '/torrents/delete') {
      const hash = new URLSearchParams(body.toString()).get('hashes')!
      this.removed.push(hash)
      this.torrents.delete(hash)
      response.end()
    } else {
      this.added++
      const name = Object.values(this.files).find(
        (f) => body.includes(torrentFor(f).bytes) || body.includes(torrentFor(f).hash),
      )!
      const hash = this.put(name)
      if (this.isMagnet) {
        this.torrents.get(hash)!.state = 'metaDL'
      } else if (/name="stopped"\r\n\r\ntrue/.test(body.toString('latin1'))) {
        this.torrents.get(hash)!.state = 'stoppedDL'
      }
      json(200, {})
    }
  }

  put(name: string | string[], category = 'media-cabinet') {
    const { hash } = torrentFor(name)
    this.torrents!.set(hash, {
      hash,
      state: 'downloading',
      progress: 0,
      amount_left: 9,
      num_seeds: 1,
      category,
      save_path: '/downloads',
      files: [name].flat().map((path, index) => ({
        path: Array.isArray(name) ? `Pack/${path}` : path,
        index,
        size: 9,
        progress: 0,
        priority: 1,
      })),
    })
    return hash
  }
}

function torrentFor(name: string | string[]) {
  const text = (value: string) => `${Buffer.byteLength(value)}:${value}`
  const rest = '12:piece lengthi16384e6:pieces0:e'
  const info = Array.isArray(name)
    ? `d5:filesl${name
        .map((n) => `d6:lengthi9e4:pathl${n.split('/').map(text).join('')}ee`)
        .join('')}e4:name4:Pack${rest}`
    : `d6:lengthi9e4:name${text(name)}${rest}`
  return {
    bytes: Buffer.from(`d4:info${info}e`),
    hash: createHash('sha1').update(info).digest('hex'),
  }
}

export async function start(t: TestContext): Promise<Fakes> {
  const fakes = new Fakes()
  const server = createServer((request, response) => void fakes.handle(request, response))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fakes.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return fakes
}

export async function until(what: string, done: () => boolean) {
  const end = Date.now() + 5000
  while (!done()) {
    if (Date.now() > end) {
      throw new Error(`never: ${what}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
