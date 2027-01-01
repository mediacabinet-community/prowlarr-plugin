// Reads just enough of .torrent files and magnet addresses to know a torrent's
// ID, as qBittorrent gives it, and its files.

import { createHash } from 'node:crypto'
import type { File } from './files.ts'

export type Torrent =
  | { hash: string; magnet: string }
  /** `files` is null when they're only listed in the newer (v2) way. */
  | { hash: string; bytes: Uint8Array; files: File[] | null }

type Value = number | Buffer | Value[] | Map<string, Value>

/** Decodes bencoding. Also gives the bytes of the top level's `info`. */
function decode(data: Buffer): { value: Value; info: Buffer | null } {
  let at = 0
  let info: Buffer | null = null

  const until = (end: string) => {
    const stop = data.indexOf(end, at)
    if (stop < 0) {
      throw new Error('cut off')
    }
    const text = data.toString('latin1', at, stop)
    at = stop + 1
    return text
  }

  const read = (depth: number): Value => {
    if (depth > 100) {
      throw new Error('too deep')
    }
    const kind = String.fromCharCode(data[at] ?? 0)
    if (kind === 'i') {
      at++
      return Number(until('e'))
    }
    if (kind === 'l') {
      at++
      const list: Value[] = []
      while (data[at] !== 0x65) {
        list.push(read(depth + 1))
      }
      at++
      return list
    }
    if (kind === 'd') {
      at++
      const map = new Map<string, Value>()
      while (data[at] !== 0x65) {
        const key = read(depth + 1)
        if (!Buffer.isBuffer(key)) {
          throw new Error('a key that isn’t text')
        }
        const start = at
        map.set(key.toString(), read(depth + 1))
        if (depth === 0 && key.toString() === 'info') {
          info = data.subarray(start, at)
        }
      }
      at++
      return map
    }
    const length = Number(until(':'))
    if (!Number.isInteger(length) || length < 0 || at + length > data.length) {
      throw new Error('a bad length')
    }
    at += length
    return data.subarray(at - length, at)
  }

  return { value: read(0), info }
}

const hashOf = (kind: string, bytes: Uint8Array) => createHash(kind).update(bytes).digest('hex')

/** Null when it isn't a torrent. */
export function readTorrent(bytes: Uint8Array): Torrent | null {
  try {
    const { value, info: raw } = decode(Buffer.from(bytes))
    const info = value instanceof Map ? value.get('info') : null
    if (!raw || !(info instanceof Map)) {
      return null
    }
    // With both, qBittorrent goes by the newer one, cut to the older's length.
    const hash =
      info.get('meta version') === 2 ? hashOf('sha256', raw).slice(0, 40) : hashOf('sha1', raw)
    return { hash, bytes, files: filesIn(info) }
  } catch {
    return null
  }
}

function filesIn(info: Map<string, Value>): File[] | null {
  const name = String(info.get('name') ?? '')
  const length = info.get('length')
  if (typeof length === 'number') {
    return [{ path: name, size: length }]
  }
  const files = info.get('files')
  if (!Array.isArray(files)) {
    return null
  }
  return files.flatMap((file) => {
    const path = file instanceof Map ? file.get('path') : null
    return file instanceof Map && Array.isArray(path)
      ? [{ path: [name, ...path.map(String)].join('/'), size: Number(file.get('length')) }]
      : []
  })
}

/** Null when it has no ID this knows. */
export function readMagnet(magnet: string): Torrent | null {
  let topics: string[]
  try {
    topics = new URL(magnet).searchParams.getAll('xt')
  } catch {
    return null
  }
  const find = (pattern: RegExp) =>
    topics.map((t) => pattern.exec(t)?.[1]).find((t) => t !== undefined)
  const v2 = find(/^urn:btmh:1220([0-9a-f]{64})$/i)
  if (v2) {
    return { hash: v2.slice(0, 40).toLowerCase(), magnet }
  }
  const hex = find(/^urn:btih:([0-9a-f]{40})$/i)
  if (hex) {
    return { hash: hex.toLowerCase(), magnet }
  }
  const base32 = find(/^urn:btih:([a-z2-7]{32})$/i)
  return base32 ? { hash: fromBase32(base32), magnet } : null
}

function fromBase32(text: string): string {
  let bits = 0n
  for (const c of text.toLowerCase()) {
    bits = (bits << 5n) | BigInt('abcdefghijklmnopqrstuvwxyz234567'.indexOf(c))
  }
  return bits.toString(16).padStart(40, '0')
}
