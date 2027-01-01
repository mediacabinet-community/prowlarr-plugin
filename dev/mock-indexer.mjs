// A made-up torrent indexer: a Torznab API, .torrent files, and the files in
// them. The torrents have a web seed, which is this server, so a client really
// downloads them without a tracker or another client. No dependencies.
//
// Searches are loose on purpose, as real indexers' are: they look at the
// title's words and ignore the year, season and episode.

import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const port = Number(process.env.PORT)
/** This server, for a browser and for the other containers. */
const { PUBLIC_URL, INTERNAL_URL } = process.env
const PIECE = 256 * 1024
/** Bytes a second for a `slow` release. */
const SLOW_RATE = 300 * 1024
/** How long a search at /slow takes: longer than Media Cabinet waits. */
const SLOW_SEARCH_MS = 40_000

const MOVIE = 2000
const TV = 5000

// ── Releases ────────────────────────────────────────────────────────────────

/** The files of a season of Night Harbor. */
function episodes(season, count, ending, clip) {
  return Array.from({ length: count }, (_, i) => [
    `Night.Harbor.S0${season}E0${i + 1}.${ending}.mkv`,
    clip,
  ])
}

/**
 * `clip` is the video a release holds, or `files` lists several. `link` is
 * what its download link gives: a torrent, `magnet` (nobody has its metadata,
 * so it never starts) or `gone`. `dead` has nobody to download from.
 */
const RELEASES = [
  { name: 'Big.Buck.Bunny.2008.1080p.BluRay.x264-MOCK', cat: MOVIE, clip: '1080', seeders: 40 },
  { name: 'Big.Buck.Bunny.2008.720p.WEB-DL.H264-MOCK', cat: MOVIE, clip: '720', seeders: 25 },
  // Downloads slowly: for progress, cancel and restarts.
  { name: 'Big.Buck.Bunny.2008.2160p.WEB-DL.H265-SLOW', cat: MOVIE, clip: '2160', seeders: 3, slow: true },
  // Not the film.
  { name: 'Big.Buck.Bunny.Returns.2019.1080p.WEB-DL-WRONG', cat: MOVIE, clip: '1080', seeders: 90 },
  { name: 'Big.Buck.Bunny.1978.1080p.BluRay-WRONGYEAR', cat: MOVIE, clip: '1080', seeders: 80 },

  // A folder with a sample and an extra next to the film.
  {
    name: 'Sintel.2010.1080p.BluRay.x264-MOCK',
    cat: MOVIE,
    seeders: 31,
    files: [
      ['Sintel.2010.1080p.BluRay.x264-MOCK.mkv', '1080'],
      ['Sample/sintel.2010.1080p-sample.mkv', '480'],
      ['Extras/Making.Of-featurette.mkv', '720'],
      ['release.nfo', 'nfo'],
    ],
  },
  { name: 'Sintel.2010.720p.WEB-DL-DEAD', cat: MOVIE, clip: '720', seeders: 0, dead: true },
  { name: 'Sintel.2010.480p.DVDRip-MAGNET', cat: MOVIE, clip: '480', seeders: 1, link: 'magnet' },

  { name: 'Tears.of.Steel.2012.1080p.WEB-DL.H264-MOCK', cat: MOVIE, clip: '1080', seeders: 18 },
  { name: 'Tears.of.Steel.2012.720p.WEB-DL-GONE', cat: MOVIE, clip: '720', seeders: 7, link: 'gone' },
  // Holds only an archive.
  {
    name: 'Tears.of.Steel.2012.2160p.BluRay-PACKED',
    cat: MOVIE,
    seeders: 5,
    files: [['tears.of.steel.rar', '2160']],
  },

  // The test server lacks S01E04 and S02E04 to E06, and has S02E02 and E03 in one file.
  { name: 'Night.Harbor.S01E04.1080p.WEB-DL.H264-MOCK', cat: TV, clip: '1080', seeders: 22 },
  { name: 'Night.Harbor.S02E04.1080p.WEB-DL.H264-MOCK', cat: TV, clip: '1080', seeders: 20 },
  { name: 'Night.Harbor.2019.S02E04.720p.HDTV.x264-MOCK', cat: TV, clip: '720', seeders: 12 },
  { name: 'Night.Harbor.S02E03.1080p.WEB-DL.H264-OTHER', cat: TV, clip: '1080', seeders: 60 },
  { name: 'Night.Harbor.Patrol.S02E04.1080p.WEB-DL-WRONG', cat: TV, clip: '1080', seeders: 70 },
  // Packs. The first is a whole season, with a sample.
  {
    name: 'Night.Harbor.S02.1080p.WEB-DL.H264-PACK',
    cat: TV,
    seeders: 50,
    files: [
      ...episodes(2, 6, '1080p.WEB-DL.H264-PACK', '1080'),
      ['Sample/night.harbor.s02e04.sample.mkv', '480'],
    ],
  },
  // Says it's the season, but lacks the last episode.
  {
    name: 'Night.Harbor.S02.720p.WEB-DL.H264-SHORT',
    cat: TV,
    seeders: 15,
    files: episodes(2, 5, '720p.WEB-DL.H264-SHORT', '720'),
  },
  // Has more episodes than the season does, so the numbers are another order's.
  {
    name: 'Night.Harbor.S02.480p.DVDRip-ORDER',
    cat: TV,
    seeders: 9,
    files: episodes(2, 8, '480p.DVDRip-ORDER', '480'),
  },
  {
    name: 'Night.Harbor.S01-S02.2160p.WEB-DL.H265-SLOW',
    cat: TV,
    seeders: 4,
    slow: true,
    files: [1, 2].flatMap((season) =>
      episodes(season, 6, '2160p.WEB-DL.H265-SLOW', '2160').map(([path, clip]) => [
        `Season ${season}/${path}`,
        clip,
      ]),
    ),
  },
]

// ── Torrents ────────────────────────────────────────────────────────────────

/** Bencodes strings, buffers, whole numbers, lists and objects. */
function bencode(value) {
  if (typeof value === 'number') {
    return Buffer.from(`i${value}e`)
  }
  if (typeof value === 'string' || Buffer.isBuffer(value)) {
    const bytes = Buffer.from(value)
    return Buffer.concat([Buffer.from(`${bytes.length}:`), bytes])
  }
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from('l'), ...value.map(bencode), Buffer.from('e')])
  }
  const parts = Object.keys(value)
    .sort()
    .flatMap((key) => [bencode(key), bencode(value[key])])
  return Buffer.concat([Buffer.from('d'), ...parts, Buffer.from('e')])
}

const sha1 = (bytes) => createHash('sha1').update(bytes).digest()

const clips = new Map()
function clip(name) {
  if (!clips.has(name)) {
    const source = `/clips/${name === 'nfo' ? 'release.nfo' : `${name}.mkv`}`
    clips.set(name, { source, bytes: readFileSync(source) })
  }
  return clips.get(name)
}

function build(release, index) {
  const id = String(index + 1)
  const single = !release.files
  const files = (release.files ?? [[`${release.name}.mkv`, release.clip]]).map(([path, name]) => ({
    path,
    ...clip(name),
  }))
  const content = Buffer.concat(files.map((f) => f.bytes))
  const pieces = []
  for (let at = 0; at < content.length; at += PIECE) {
    pieces.push(sha1(content.subarray(at, at + PIECE)))
  }
  const info = {
    name: single ? files[0].path : release.name,
    'piece length': PIECE,
    pieces: Buffer.concat(pieces),
    ...(single
      ? { length: content.length }
      : { files: files.map((f) => ({ length: f.bytes.length, path: f.path.split('/') })) }),
  }
  const torrent = bencode({
    info,
    ...(release.dead ? {} : { 'url-list': `${INTERNAL_URL}/files/${id}/` }),
  })
  // Where each file is below the web seed's address.
  const served = new Map(
    files.map((f) => [single ? f.path : `${release.name}/${f.path}`, f]),
  )
  const hash = sha1(bencode(info)).toString('hex')
  return { ...release, id, torrent, served, hash, size: content.length }
}

const releases = RELEASES.map(build)

// ── Torznab ─────────────────────────────────────────────────────────────────

const escape = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const words = (text) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<caps>
  <server title="Mock indexer"/>
  <limits default="100" max="100"/>
  <searching>
    <search available="yes" supportedParams="q"/>
    <tv-search available="yes" supportedParams="q,season,ep"/>
    <movie-search available="yes" supportedParams="q"/>
  </searching>
  <categories>
    <category id="${MOVIE}" name="Movies"/>
    <category id="${TV}" name="TV"/>
  </categories>
</caps>`

function search(params) {
  const wanted = words(params.get('q') ?? '').filter((w) => !/^(s\d+(e\d+)?|e\d+|(19|20)\d\d)$/.test(w))
  const cats = (params.get('cat') ?? '').split(',').filter(Boolean).map(Number)
  const found = releases.filter((r) => {
    const has = words(r.name)
    // A category such as 5040 is part of 5000.
    const inCats = cats.length === 0 || cats.some((c) => Math.floor(c / 1000) * 1000 === r.cat)
    return inCats && wanted.every((w) => has.includes(w))
  })
  const items = Number(params.get('offset') ?? 0) > 0 ? [] : found
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
<channel><title>Mock indexer</title>
${items.map(item).join('\n')}
</channel></rss>`
}

function item(r) {
  const page = `${PUBLIC_URL}/details/${r.id}`
  const link = `${INTERNAL_URL}/download/${r.id}.torrent`
  // The first was published an hour ago, each next one a day earlier.
  const date = new Date(Date.now() - 3600e3 - (Number(r.id) - 1) * 86400e3).toUTCString()
  const attr = (name, value) => `<torznab:attr name="${name}" value="${escape(value)}"/>`
  return `<item>
<title>${escape(r.name)}</title><guid>${page}</guid><comments>${page}</comments>
<pubDate>${date}</pubDate><size>${r.size}</size><link>${link}</link>
<enclosure url="${link}" length="${r.size}" type="application/x-bittorrent"/>
${attr('category', r.cat)}${attr('seeders', r.seeders)}${attr('peers', r.seeders)}${attr('infohash', r.hash)}
</item>`
}

// ── The server ──────────────────────────────────────────────────────────────

function sendFile(request, response, file, slow) {
  const size = file.bytes.length
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start > end) {
    response.writeHead(416, { 'content-range': `bytes */${size}` }).end()
    return
  }
  response.writeHead(range ? 206 : 200, {
    'accept-ranges': 'bytes',
    'content-length': end - start + 1,
    'content-type': 'application/octet-stream',
    ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }),
  })
  if (request.method === 'HEAD') {
    response.end()
    return
  }
  const stream = createReadStream(file.source, { start, end, highWaterMark: 32 * 1024 })
  if (slow) {
    stream.on('data', (chunk) => {
      stream.pause()
      setTimeout(() => stream.resume(), (chunk.length / SLOW_RATE) * 1000)
    })
  }
  response.on('close', () => stream.destroy())
  stream.pipe(response)
}

function handle(request, response) {
  const url = new URL(request.url, INTERNAL_URL)
  const path = decodeURIComponent(url.pathname)
  const send = (status, type, body) => response.writeHead(status, { 'content-type': type }).end(body)

  const api = /^(\/slow)?\/api\/?$/.exec(path)
  if (api) {
    if (url.searchParams.get('t') === 'caps') {
      send(200, 'application/xml', CAPS)
      return
    }
    // Without a query it's Prowlarr's test, which has to pass.
    const wait = api[1] && url.searchParams.get('q') ? SLOW_SEARCH_MS : 0
    setTimeout(() => send(200, 'application/rss+xml', search(url.searchParams)), wait)
    return
  }

  const [, kind, id, rest] = /^\/(download|details|files)\/(\d+)(?:\.torrent|\/(.*))?$/.exec(path) ?? []
  const release = releases.find((r) => r.id === id)
  const file = kind === 'files' && !release?.dead ? release?.served.get(rest) : undefined
  if (path === '/releases') {
    send(200, 'application/json', JSON.stringify(releases.map(({ name, hash, size }) => ({ name, hash, size }))))
  } else if (kind === 'details' && release) {
    send(200, 'text/plain; charset=utf-8', `${release.name}\n${release.size} bytes\n${release.hash}\n`)
  } else if (kind === 'download' && release?.link === 'magnet') {
    const location = `magnet:?xt=urn:btih:${release.hash}&dn=${encodeURIComponent(release.name)}`
    response.writeHead(302, { location }).end()
  } else if (kind === 'download' && release && release.link !== 'gone') {
    send(200, 'application/x-bittorrent', release.torrent)
  } else if (file) {
    sendFile(request, response, file, release.slow)
  } else {
    send(404, 'text/plain', 'not found')
  }
}

createServer((request, response) => {
  console.log(request.method, request.url, request.headers.range ?? '')
  try {
    handle(request, response)
  } catch (e) {
    console.error(e)
    response.destroy()
  }
}).listen(port, () => console.log(`mock indexer on ${port} with ${releases.length} releases`))
