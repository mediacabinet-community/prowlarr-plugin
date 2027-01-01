import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { readMagnet, readTorrent } from '../src/torrent.ts'

const sha = (kind: string, text: string) => createHash(kind).update(text).digest('hex')

test('a single file', () => {
  const info = 'd6:lengthi42e4:name5:a.mkv12:piece lengthi16384e6:pieces0:e'
  const torrent = readTorrent(Buffer.from(`d8:announce3:url4:info${info}e`))
  assert.ok(torrent && 'files' in torrent)
  assert.equal(torrent.hash, sha('sha1', info))
  assert.deepEqual(torrent.files, [{ path: 'a.mkv', size: 42 }])
})

test('a folder', () => {
  const info = 'd5:filesld6:lengthi7e4:pathl3:sub5:b.mkveee4:name3:dire'
  const torrent = readTorrent(Buffer.from(`d4:info${info}e`))
  assert.ok(torrent && 'files' in torrent)
  assert.deepEqual(torrent.files, [{ path: 'dir/sub/b.mkv', size: 7 }])
})

test('the newer version has another kind of hash', () => {
  const info = 'd12:meta versioni2e4:name1:ae'
  const torrent = readTorrent(Buffer.from(`d4:info${info}e`))
  assert.ok(torrent && 'files' in torrent)
  assert.equal(torrent.hash, sha('sha256', info).slice(0, 40))
  assert.equal(torrent.files, null)
})

test('what isn’t a torrent', () => {
  for (const text of ['', '<html>', 'd4:infoi1ee', 'd4:info', 'd4:info999:a', 'l'.repeat(5000)]) {
    assert.equal(readTorrent(Buffer.from(text)), null, text.slice(0, 20))
  }
})

test('magnet addresses', () => {
  const hex = '692919FC8B2FD27F04DCD21A7D161FB753906C76'
  assert.equal(readMagnet(`magnet:?xt=urn:btih:${hex}&dn=x`)?.hash, hex.toLowerCase())
  assert.equal(readMagnet(`magnet:?xt=urn:btih:${'A'.repeat(31)}B`)?.hash, '1'.padStart(40, '0'))
  const v2 = 'ab'.repeat(32)
  assert.equal(
    readMagnet(`magnet:?xt=urn:btih:${hex}&xt=urn:btmh:1220${v2}`)?.hash,
    v2.slice(0, 40),
  )
  assert.equal(readMagnet('magnet:?dn=x'), null)
})
