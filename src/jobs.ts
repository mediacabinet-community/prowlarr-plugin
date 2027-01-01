// What's being fetched, on disk, so that a restart neither loses nor repeats it.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Numbering } from './files.ts'
import type { Item } from './protocol.ts'

export type JobState =
  /** Getting the torrent and handing it to qBittorrent. */
  'adding' | 'downloading' | 'importing' | 'complete' | 'failed' | 'cancelled'

export interface Job {
  id: number
  item: Item
  resultId: string
  title: string
  /** The torrent, once it's known. */
  hash: string | null
  /** Whether the plugin added the torrent, and so may remove it. */
  ours: boolean
  state: JobState
  /** For the admin: why it failed, or what it waits for. */
  message: string | null
  /** Imports the server may have received. */
  tries: number
  /** Whether the server knows how it ended. */
  reported: boolean
  /** The pack it's picked from, if it is one. */
  packId: string | null
  /** Its file's number in the torrent, once the files of a pack are chosen. */
  file: number | null
  /** Null to go by the plugin's setting. */
  replace: boolean | null
}

export interface Picked {
  item: Item
  replace?: boolean | null
}

/** Episodes picked together from one torrent. */
export interface Pack {
  /** Also the group in reports. */
  id: string
  title: string
  series: Numbering
  /** Whether there's more than one, so that they're shown as a group. */
  isGroup: boolean
  /** Whether the torrent was added for it, so that the rest of its files can be left out. */
  isNew: boolean
  /** Whether the files to get are chosen in qBittorrent. */
  isChosen: boolean
}

export const isLive = (job: Job) =>
  job.state === 'adding' || job.state === 'downloading' || job.state === 'importing'

type Row = Record<string, string | number | null>

const toJob = (row: Row): Job => ({
  id: Number(row.id),
  item: JSON.parse(String(row.item)),
  resultId: String(row.result_id),
  title: String(row.title),
  hash: row.hash as string | null,
  ours: row.ours === 1,
  state: row.state as JobState,
  message: row.message as string | null,
  tries: Number(row.tries),
  reported: row.reported === 1,
  packId: row.pack_id as string | null,
  file: row.file as number | null,
  replace: row.replace_old === null ? null : row.replace_old === 1,
})

const toPack = (row: Row): Pack => ({
  id: String(row.id),
  title: String(row.title),
  series: JSON.parse(String(row.series)),
  isGroup: row.is_group === 1,
  isNew: row.is_new === 1,
  isChosen: row.is_chosen === 1,
})

export class Jobs {
  readonly #db: DatabaseSync

  /** `:memory:` for tests. */
  constructor(folder: string) {
    if (folder !== ':memory:') {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
    }
    this.#db = new DatabaseSync(folder === ':memory:' ? folder : join(folder, 'jobs.db'))
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL,
        item TEXT NOT NULL,
        result_id TEXT NOT NULL,
        title TEXT NOT NULL,
        hash TEXT,
        ours INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'adding',
        message TEXT,
        tries INTEGER NOT NULL DEFAULT 0,
        reported INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      ) STRICT;
      CREATE INDEX IF NOT EXISTS jobs_item ON jobs (item_id);
      CREATE INDEX IF NOT EXISTS jobs_hash ON jobs (hash);
    `)
    const { user_version: version } = this.#db.prepare('PRAGMA user_version').get() as Row
    if (version === 0) {
      this.#db.exec(`
        BEGIN;
        CREATE TABLE packs (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          series TEXT NOT NULL,
          is_group INTEGER NOT NULL,
          is_new INTEGER NOT NULL DEFAULT 0,
          is_chosen INTEGER NOT NULL DEFAULT 0
        ) STRICT;
        ALTER TABLE jobs ADD COLUMN pack_id TEXT REFERENCES packs (id);
        ALTER TABLE jobs ADD COLUMN file INTEGER;
        ALTER TABLE jobs ADD COLUMN replace_old INTEGER;
        CREATE INDEX jobs_pack ON jobs (pack_id);
        PRAGMA user_version = 1;
        COMMIT;
      `)
    }
  }

  #all(where: string, ...values: (string | number)[]): Job[] {
    return this.#db
      .prepare(`SELECT * FROM jobs WHERE ${where} ORDER BY id`)
      .all(...values)
      .map((row) => toJob(row as Row))
  }

  add(
    { item, replace = null }: Picked,
    resultId: string,
    title: string,
    packId: string | null = null,
  ): Job {
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO jobs (item_id, item, result_id, title, pack_id, replace_old)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.item_id,
        JSON.stringify(item),
        resultId,
        title,
        packId,
        replace === null ? null : Number(replace),
      )
    return this.get(Number(lastInsertRowid))
  }

  /** All of them or none. */
  addPack(
    pack: Pick<Pack, 'id' | 'title' | 'series' | 'isGroup'>,
    picked: Picked[],
    resultId: string,
    title: string,
  ): Job[] {
    this.#db.exec('BEGIN')
    try {
      this.#db
        .prepare('INSERT INTO packs (id, title, series, is_group) VALUES (?, ?, ?, ?)')
        .run(pack.id, pack.title, JSON.stringify(pack.series), Number(pack.isGroup))
      const jobs = picked.map((p) => this.add(p, resultId, title, pack.id))
      this.#db.exec('COMMIT')
      return jobs
    } catch (e) {
      this.#db.exec('ROLLBACK')
      throw e
    }
  }

  pack(id: string): Pack {
    return toPack(this.#db.prepare('SELECT * FROM packs WHERE id = ?').get(id) as Row)
  }

  updatePack(id: string, { isNew, isChosen }: Pick<Pack, 'isNew' | 'isChosen'>) {
    this.#db
      .prepare('UPDATE packs SET is_new = ?, is_chosen = ? WHERE id = ?')
      .run(Number(isNew), Number(isChosen), id)
  }

  inPack(id: string): Job[] {
    return this.#all('pack_id = ?', id)
  }

  get(id: number): Job {
    return this.#all('id = ?', id)[0]!
  }

  /** The newest for an item. */
  latest(itemId: number): Job | null {
    return this.#all('item_id = ?', itemId).at(-1) ?? null
  }

  live(): Job[] {
    return this.#all("state IN ('adding', 'downloading', 'importing')")
  }

  /** Ended, and the server hasn't been told. */
  unreported(): Job[] {
    return this.#all("state IN ('complete', 'failed', 'cancelled') AND reported = 0")
  }

  /** Those that still need a torrent. */
  needing(hash: string): Job[] {
    return this.#all("hash = ? AND state NOT IN ('failed', 'cancelled')", hash)
  }

  /** Whether the plugin added this torrent for an earlier job. */
  added(hash: string): boolean {
    return this.#all('hash = ? AND ours = 1', hash).length > 0
  }

  update(id: number, changes: Partial<Omit<Job, 'id' | 'item' | 'packId' | 'replace'>>): Job {
    const job = { ...this.get(id), ...changes }
    this.#db
      .prepare(
        `UPDATE jobs SET title = ?, hash = ?, ours = ?, state = ?, message = ?, tries = ?,
           reported = ?, file = ? WHERE id = ?`,
      )
      .run(
        job.title,
        job.hash,
        Number(job.ours),
        job.state,
        job.message,
        job.tries,
        Number(job.reported),
        job.file,
        id,
      )
    return job
  }

  close() {
    this.#db.close()
  }
}
