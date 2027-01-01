// Everything after a pick: hands the torrent to qBittorrent, follows it, and
// has Media Cabinet import the videos.
//
// Each episode or movie is a job. Those picked together from a pack share a
// torrent and are followed together, but each is reported and ends by itself.

import { randomUUID } from 'node:crypto'
import type { Cabinet, ImportRequest } from './cabinet.ts'
import { chooseVideo, episodesIn, type File, filesByEpisode } from './files.ts'
import { isLive, type Job, type Jobs, type Pack, type Picked } from './jobs.ts'
import { log, messageOf } from './log.ts'
import { episodeName } from './match.ts'
import { GONE, NOT_SET_UP, OTHER, PluginError } from './protocol.ts'
import type { Item, Report } from './protocol.ts'
import { getTorrent } from './prowlarr.ts'
import * as qbittorrent from './qbittorrent.ts'
import type { TorrentFile, TorrentInfo } from './qbittorrent.ts'
import type { Kept } from './search.ts'
import { mapPath, type Settings } from './settings.ts'

export interface Times {
  /** Between checks of qBittorrent. */
  poll: number
  /** A report expires after an hour. */
  repeat: number
  /** How long a torrent may be missing before it counts as removed. */
  missing: number
  /** Before an import without an answer is tried again. */
  retry: number
  /** How long a file must have been done while the rest of its torrent isn't. */
  settle: number
}

const TIMES: Times = {
  poll: 5000,
  repeat: 15 * 60_000,
  missing: 30_000,
  retry: 60_000,
  settle: 4000,
}
const MAX_TRIES = 30
const NOT_IN_PACK = 'Not in this pack.'
const REMOVED = 'The torrent was removed from qBittorrent.'

function nameOf({ series_title: series, title, number }: Item) {
  if (!series) {
    return title
  }
  return `${series} ${number?.number == null ? title : episodeName(number.season, number.number)}`
}

const isBusy = (torrent: TorrentInfo) => /^(checking|moving)/.test(torrent.state)
const isDone = (torrent: TorrentInfo) =>
  torrent.progress === 1 && torrent.amount_left === 0 && !isBusy(torrent)

export class Downloads {
  readonly #jobs: Jobs
  readonly #cabinet: Cabinet
  readonly #times: Times
  #source: string | null = null
  #settings: Settings | null = null
  #timer: NodeJS.Timeout | undefined
  #isHurried = false
  #stopped = false
  /** The last report on each job, so that only changes are sent. */
  readonly #sent = new Map<number, { text: string; at: number }>()
  /** When each torrent was last there, by its hash. */
  readonly #seen = new Map<string, number>()
  /** Since when a file is done, by job. */
  readonly #doneAt = new Map<number, number>()
  /** Imports under way, by job or pack, and when others may be tried again. */
  readonly #importing = new Set<string>()
  readonly #retryAt = new Map<number, number>()
  /**
   * What's being done, so that a cancel doesn't cross a pick or a report: by
   * job or pack, then by torrent, then the reports on each item. Taken in that
   * order, so that two never wait for each other.
   */
  readonly #turns = new Map<string, Promise<unknown>>()

  constructor(jobs: Jobs, cabinet: Cabinet, times: Partial<Times> = {}) {
    this.#jobs = jobs
    this.#cabinet = cabinet
    this.#times = { ...TIMES, ...times }
  }

  /** Begins, or goes on with other settings. */
  update(source: string, settings: Settings | null) {
    const first = this.#source === null
    this.#source = source
    this.#settings = settings
    if (first) {
      this.#resume()
      void this.#loop()
    }
  }

  stop() {
    this.#stopped = true
    clearTimeout(this.#timer)
  }

  // ── What the server asks ──────────────────────────────────────────────────

  /**
   * Those of these items that this result isn't being fetched for already, as
   * the same pick may come twice. Refuses if another result is.
   */
  notYet(itemIds: number[], resultId: string): number[] {
    return itemIds.filter((id) => {
      const last = this.#jobs.latest(id)
      if (!last || !isLive(last)) {
        return true
      }
      if (last.resultId !== resultId) {
        const what = itemIds.length > 1 ? `${nameOf(last.item)} from` : ''
        throw new PluginError(
          OTHER,
          `It’s already getting ${what && `${what} `}“${last.title}”. Cancel that first.`,
        )
      }
      return false
    })
  }

  pick(resultId: string, { release, series, pack }: Omit<Kept, 'owner'>, picked: Picked[]) {
    const { title } = release
    let jobs: Job[]
    if (pack !== null && series) {
      const about = {
        id: randomUUID(),
        title: `${series.title} · ${pack}`,
        series: {
          series_id: series.series_id,
          title: series.title,
          episodes: series.episodes.map(({ item_id, number }) => ({
            item_id,
            number: number ?? null,
          })),
        },
        isGroup: picked.length > 1,
      }
      jobs = this.#jobs.addPack(about, picked, resultId, title)
    } else {
      jobs = picked.map((p) => this.#jobs.add(p, resultId, title))
    }
    log(`${jobs.map((j) => nameOf(j.item)).join(', ')}: getting ${title}`)
    void this.#start(jobs, release)
  }

  async cancel(itemId: number) {
    const find = () => {
      const job = this.#jobs.latest(itemId)
      if (!job) {
        throw new PluginError(GONE, 'There’s nothing to cancel.')
      }
      if (job.state === 'importing') {
        throw new PluginError(OTHER, 'It’s being imported already, so it can’t be stopped.')
      }
      return job
    }
    // A finished one only loses its report: its torrent goes on seeding.
    await this.#inTurn(keyOf(find()), () => this.#cancel([find()]))
  }

  /** Stops what isn't done of a pack. */
  async cancelGroup(packId: string) {
    await this.#inTurn(packId, async () => {
      const jobs = this.#jobs.inPack(packId).filter((j) => j.state !== 'cancelled')
      const open = jobs.filter((j) => j.state !== 'complete' && j.state !== 'importing')
      if (open.length === 0) {
        throw jobs.some((j) => j.state === 'importing')
          ? new PluginError(OTHER, 'The rest is being imported already, so it can’t be stopped.')
          : new PluginError(GONE, 'There’s nothing left to cancel.')
      }
      await this.#cancel(open)
    })
  }

  /** In the turn of their pack, or of the only one. */
  async #cancel(jobs: Job[]) {
    await this.#letGo(jobs.filter((j) => j.state !== 'complete'))
    for (const job of jobs) {
      if (job.state !== 'complete') {
        log(`${nameOf(job.item)}: cancelled`)
      }
      this.#forget(job)
      this.#jobs.update(job.id, { state: 'cancelled', reported: false })
    }
    await Promise.all(jobs.map((job) => this.#reportEnd(job.id)))
  }

  /**
   * Has qBittorrent stop with what only these jobs need: the whole torrent, or
   * their files in it. Jobs that were cancelled before don't count, as someone
   * may have added the torrent again since.
   */
  async #letGo(jobs: Job[]) {
    const mine = jobs.filter((j) => j.state !== 'cancelled' && j.hash && j.ours)
    const hash = mine[0]?.hash
    if (!hash) {
      return
    }
    await this.#inTurn(hash, async () => {
      if (!this.#settings) {
        throw new PluginError(NOT_SET_UP, 'The plugin isn’t set up, so it can’t reach qBittorrent.')
      }
      const at = this.#settings.qbittorrent
      const others = this.#jobs.needing(hash).filter((j) => !mine.some((m) => m.id === j.id))
      if (others.length === 0) {
        await qbittorrent.remove(at, hash)
        return
      }
      if (others.some((j) => j.packId === null)) {
        // Which file that one is isn't kept.
        return
      }
      const files = mine.flatMap((j) => (j.file === null ? [] : [j.file]))
      const unneeded = files.filter((f) => !others.some((j) => j.file === f))
      await qbittorrent.choose(at, hash, [...new Set(unneeded)], 0)
    })
  }

  // ── Starting ──────────────────────────────────────────────────────────────

  /** After a restart. */
  #resume() {
    for (const job of this.#jobs.live()) {
      if (job.state === 'adding' && !job.hash) {
        // The link isn't kept, as it has a key in it.
        this.#fail(job, 'The plugin stopped before the download began. Find it again.')
      } else {
        log(`${nameOf(job.item)}: going on with ${job.title}`)
        if (job.state === 'adding') {
          this.#jobs.update(job.id, { state: 'downloading' })
        }
      }
    }
  }

  /** `jobs` are one, or those of one pack. */
  async #start(jobs: Job[], release: Kept['release']) {
    const key = keyOf(jobs[0]!)
    const { packId } = jobs[0]!
    const live = () => jobs.map((j) => this.#jobs.get(j.id)).filter(isLive)
    try {
      await this.#inTurn(key, () =>
        Promise.all(live().map((job) => this.#report(job, { state: 'queued' }))),
      )
      const torrent = await getTorrent(release)
      await this.#inTurn(key, async () => {
        if ('files' in torrent && torrent.files) {
          // Better to know now than after the download.
          this.#checkFiles(live(), torrent.files)
        }
        const left = live()
        if (left.length === 0) {
          // Cancelled in the meantime, or none of them is in it.
          return
        }
        const { qbittorrent: at, category } = this.#ready()
        const { hash } = torrent
        await this.#inTurn(hash, async () => {
          const [there] = await qbittorrent.list(at, [hash])
          const ours = !there || (this.#jobs.added(hash) && there.category === category)
          // Before adding: after a crash in between, it's looked for by this.
          for (const job of left) {
            this.#jobs.update(job.id, { hash, ours })
          }
          if (packId) {
            this.#jobs.updatePack(packId, { isNew: !there, isChosen: false })
          }
          if (!there) {
            await qbittorrent.add(at, torrent, category, packId !== null)
          }
          this.#seen.set(hash, Date.now())
        })
        for (const job of left) {
          this.#jobs.update(job.id, { state: 'downloading' })
        }
      })
      this.#hurry()
    } catch (e) {
      for (const job of live()) {
        this.#fail(job, messageOf(e))
      }
    }
  }

  /**
   * Finds each job's file. Throws if none can be used, and fails those that
   * aren't in there.
   */
  #checkFiles<F extends File>(jobs: Job[], files: F[]): Map<number, F> {
    const [first] = jobs
    if (!first) {
      return new Map()
    }
    if (!first.packId) {
      const video = chooseVideo(files, first.item)
      if ('problem' in video) {
        throw new PluginError(OTHER, video.problem)
      }
      return new Map([[first.id, files.find((f) => f.path === video.path)!]])
    }
    const wanted = jobs.map((j) => j.item.item_id)
    const found = filesByEpisode(files, this.#jobs.pack(first.packId).series, wanted)
    if ('problem' in found) {
      throw new PluginError(OTHER, found.problem)
    }
    const byJob = new Map<number, F>()
    for (const job of jobs) {
      const file = found.files.get(job.item.item_id)
      if (file) {
        byJob.set(job.id, file)
      } else {
        this.#fail(job, NOT_IN_PACK)
      }
    }
    return byJob
  }

  #ready(): Settings {
    if (!this.#settings) {
      throw new PluginError(NOT_SET_UP, 'The plugin isn’t set up yet.')
    }
    return this.#settings
  }

  // ── Following ─────────────────────────────────────────────────────────────

  async #loop() {
    this.#timer = undefined
    this.#isHurried = false
    try {
      await this.#check()
    } catch (e) {
      log(`checking failed: ${messageOf(e)}`)
    }
    if (!this.#stopped) {
      this.#timer = setTimeout(() => void this.#loop(), this.#isHurried ? 0 : this.#times.poll)
    }
  }

  /** Checks at once, or again once the check that's going on is done. */
  #hurry() {
    this.#isHurried = true
    if (this.#timer && !this.#stopped) {
      clearTimeout(this.#timer)
      void this.#loop()
    }
  }

  async #check() {
    const jobs = this.#jobs.live().filter((j) => j.state !== 'adding')
    if (jobs.length > 0) {
      let torrents: Map<string, TorrentInfo> | null = null
      let problem = ''
      try {
        const { qbittorrent: at } = this.#ready()
        const hashes = [...new Set(jobs.map((j) => j.hash!))]
        torrents = new Map((await qbittorrent.list(at, hashes)).map((t) => [t.hash, t]))
      } catch (e) {
        problem = messageOf(e)
      }
      const together = Map.groupBy(jobs, keyOf)
      await Promise.all(
        [...together].map(([key, group]) =>
          this.#inTurn(key, async () => {
            const now = group.map((j) => this.#jobs.get(j.id))
            const importing = now.filter((j) => j.state === 'importing')
            const downloading = now.filter((j) => j.state === 'downloading')
            if (importing.length > 0) {
              this.#importNext(importing)
            }
            if (downloading.length === 0) {
              return
            }
            if (!torrents) {
              await this.#reportAll(downloading, { state: 'active', message: problem })
            } else {
              await this.#follow(downloading, torrents.get(downloading[0]!.hash!))
            }
          }).catch((e) => log(`${group[0]!.title}: ${messageOf(e)}`)),
        ),
      )
    }
    await Promise.all(this.#jobs.unreported().map(({ id }) => this.#reportEnd(id)))
  }

  /** `jobs` are one, or those of one pack. */
  async #follow(jobs: Job[], torrent: TorrentInfo | undefined) {
    const { hash, packId } = jobs[0]!
    if (!torrent) {
      const seen = this.#seen.get(hash!) ?? Date.now()
      this.#seen.set(hash!, seen)
      if (Date.now() - seen > this.#times.missing) {
        this.#failAll(jobs, REMOVED)
      }
      return
    }
    this.#seen.set(hash!, Date.now())
    const { state } = torrent
    if (state === 'error') {
      this.#failAll(jobs, 'qBittorrent reports an error, such as a full disk.')
    } else if (state === 'missingFiles') {
      this.#failAll(jobs, 'The downloaded files are gone.')
    } else if (packId) {
      await this.#followPack(jobs, torrent, this.#jobs.pack(packId))
    } else if (isDone(torrent)) {
      this.#importNext([this.#jobs.update(jobs[0]!.id, { state: 'importing' })])
    } else {
      await this.#report(jobs[0]!, reportOn(torrent))
    }
  }

  async #followPack(jobs: Job[], torrent: TorrentInfo, pack: Pack) {
    const { qbittorrent: at } = this.#ready()
    const isListed = !/metaDL$/i.test(torrent.state)
    const files = isListed ? await qbittorrent.files(at, torrent.hash) : []
    if (files.length === 0) {
      await this.#reportAll(jobs, WAITING)
      return
    }
    if (!pack.isChosen) {
      await this.#chooseFiles(jobs, files, pack)
      return
    }

    // Those in one file, a double episode, go together.
    const ready: Job[] = []
    const reports: Promise<void>[] = []
    for (const job of jobs) {
      const file = files.find((f) => f.index === job.file)
      if (!file) {
        this.#fail(job, NOT_IN_PACK)
      } else if (file.progress === 1 && this.#isSettled(job, torrent)) {
        ready.push(job)
      } else {
        reports.push(this.#report(job, reportOnFile(torrent, file)))
      }
    }
    await Promise.all(reports)
    // One file of a pack at a time, as each may be a large copy. The others can
    // still be cancelled until it's their turn.
    if (ready.length > 0 && !this.#importing.has(pack.id) && !this.#isImporting(pack.id)) {
      const next = ready.filter((j) => j.file === ready[0]!.file)
      this.#importNext(next.map((j) => this.#jobs.update(j.id, { state: 'importing' })))
    }
  }

  #isImporting(packId: string) {
    return this.#jobs.inPack(packId).some((j) => j.state === 'importing')
  }

  /** Whether a file that's done can be taken while the rest still downloads. */
  #isSettled(job: Job, torrent: TorrentInfo) {
    if (isDone(torrent)) {
      return true
    }
    if (torrent.download_path || isBusy(torrent)) {
      // It moves once all of it is done.
      return false
    }
    // qBittorrent may still be writing the end of it, or giving it its name.
    const since = this.#doneAt.get(job.id) ?? Date.now()
    this.#doneAt.set(job.id, since)
    return Date.now() - since >= this.#times.settle
  }

  /** Once the files are known: gets only those that are needed. */
  async #chooseFiles(jobs: Job[], files: TorrentFile[], pack: Pack) {
    const { qbittorrent: at } = this.#ready()
    const hash = jobs[0]!.hash!
    let chosen: Map<number, TorrentFile>
    try {
      chosen = this.#checkFiles(jobs, files)
    } catch (e) {
      // Nothing of it is of use, so it doesn't have to stay either.
      await this.#letGo(jobs)
      this.#failAll(jobs, messageOf(e))
      return
    }
    if (chosen.size === 0) {
      await this.#letGo(jobs)
      return
    }
    await this.#inTurn(hash, async () => {
      for (const [id, file] of chosen) {
        this.#jobs.update(id, { file: file.index })
      }
      const needed = new Set([...chosen.values()].map((f) => f.index))
      const added = files.filter((f) => needed.has(f.index) && f.priority === 0)
      if (pack.isNew) {
        // Another pick may be using the same torrent by now.
        const others = this.#jobs.needing(hash).filter((j) => isLive(j) && !chosen.has(j.id))
        if (!others.some((j) => j.packId === null)) {
          const kept = new Set([...needed, ...others.map((j) => j.file)])
          const unneeded = files.filter((f) => f.priority !== 0 && !kept.has(f.index))
          await qbittorrent.choose(at, hash, unneeded.map((f) => f.index), 0)
        }
      }
      await qbittorrent.choose(at, hash, added.map((f) => f.index), 1)
      if (pack.isNew || added.length > 0) {
        await qbittorrent.start(at, hash)
      }
      this.#jobs.updatePack(pack.id, { isNew: pack.isNew, isChosen: true })
    })
    this.#hurry()
  }

  // ── Importing ─────────────────────────────────────────────────────────────

  /**
   * Imports the file of these jobs, all in state `importing`: one, or the first
   * file of a pack. Runs by itself, as a copy can take long.
   */
  #importNext(all: Job[]) {
    const jobs = all.filter((j) => j.file === all[0]!.file)
    const [first] = jobs
    const key = keyOf(first!)
    if (this.#importing.has(key) || (this.#retryAt.get(first!.id) ?? 0) > Date.now()) {
      return
    }
    this.#importing.add(key)
    void this.#tryImport(jobs)
      .catch((e) => {
        // qBittorrent or the server is away. Neither says anything about the file.
        log(`${namesOf(jobs)}: import has to wait: ${messageOf(e)}`)
        this.#retryAt.set(first!.id, Date.now() + this.#times.retry)
      })
      .finally(() => {
        this.#importing.delete(key)
        if (first!.packId && !this.#stopped) {
          this.#hurry()
        }
      })
  }

  async #tryImport(before: Job[]) {
    const settings = this.#ready()
    const { qbittorrent: at } = settings
    // A day, as nothing is reported while the server copies.
    await this.#reportAll(before, { state: 'importing', expires_in_seconds: 86_400 })
    const jobs = before.map((j) => this.#jobs.get(j.id)).filter(isLive)
    const [first] = jobs
    if (!first) {
      // The item is gone.
      return
    }
    const [torrent] = await qbittorrent.list(at, [first.hash!])
    if (!torrent) {
      this.#failAll(jobs, REMOVED)
      return
    }
    const files = await qbittorrent.files(at, first.hash!)
    const video = this.#videoOf(first, files)
    if ('problem' in video) {
      this.#failAll(jobs, video.problem)
      return
    }
    const saved = `${torrent.save_path.replace(/\/+$/, '')}/${video.path}`
    const path = mapPath(saved, settings)
    if (path === null) {
      this.#failAll(
        jobs,
        `qBittorrent saved it as ${saved}, outside the downloads folder in the settings.`,
      )
      return
    }

    const { tries } = first
    const setTries = (n: number) => jobs.forEach((j) => this.#jobs.update(j.id, { tries: n }))
    setTries(tries + 1)
    const answer = await this.#cabinet.import({
      path,
      mode: 'hardlink',
      ...this.#target(jobs, video.path, settings),
    })
    if ('sent' in answer || [502, 503, 504].includes(answer.status)) {
      if (tries + 1 >= MAX_TRIES) {
        this.#failAll(jobs, 'Media Cabinet didn’t answer when the file was handed over.')
        return
      }
      if ('sent' in answer && !answer.sent) {
        setTries(tries)
      }
      throw new Error('no answer from Media Cabinet')
    }
    const { status, error, path: imported } = answer
    if (status < 300) {
      log(`${namesOf(jobs)}: imported to ${imported}`)
      jobs.forEach((j) => this.#end(j, 'complete', null))
    } else if (status === 409 && tries > 0) {
      // An earlier try had no answer, but went on and finished.
      log(`${namesOf(jobs)}: was imported already`)
      jobs.forEach((j) => this.#end(j, 'complete', null))
    } else {
      const reason = error ?? `Media Cabinet answered with an error (${status}).`
      // Most often a folder it can't see, so say which.
      this.#failAll(jobs, status === 409 ? reason : `${reason} (${path})`)
    }
  }

  #videoOf(job: Job, files: TorrentFile[]): { path: string } | { problem: string } {
    if (job.packId) {
      return files.find((f) => f.index === job.file) ?? { problem: NOT_IN_PACK }
    }
    return chooseVideo(files.filter((f) => f.priority !== 0), job.item)
  }

  /** What the file is, and whether it takes the place of what's there. */
  #target(
    jobs: Job[],
    path: string,
    settings: Settings,
  ): Pick<ImportRequest, 'item' | 'episodes' | 'replace'> {
    const replace = jobs.every((j) => j.replace ?? settings.replace)
    const [first] = jobs
    const item = `item:${first!.item.item_id}`
    if (!first!.packId) {
      return { item, replace }
    }
    const { series } = this.#jobs.pack(first!.packId)
    const all = episodesIn(path, series)
    if (all.length <= 1) {
      return { item, replace }
    }
    // A double episode is imported as both, since that's what it is, even if only
    // one was asked for. Then it replaces nothing.
    const numbers = series.episodes.filter((e) => all.includes(e.item_id)).map((e) => e.number!)
    return {
      item: `item:${series.series_id}`,
      episodes: numbers.map((n) => episodeName(n.season, n.number!)),
      replace: replace && all.every((id) => jobs.some((j) => j.item.item_id === id)),
    }
  }

  // ── Reporting ─────────────────────────────────────────────────────────────

  #failAll(jobs: Job[], message: string) {
    jobs.forEach((job) => this.#fail(job, message))
  }

  #fail(job: Job, message: string) {
    log(`${nameOf(job.item)}: failed: ${message}`)
    this.#end(job, 'failed', message)
  }

  #end(job: Job, state: 'complete' | 'failed', message: string | null) {
    this.#jobs.update(job.id, { state, message, reported: false })
    this.#forget(job)
    // Tried again with each check if it doesn't work now.
    void this.#reportEnd(job.id)
  }

  #forget({ id }: Job) {
    this.#doneAt.delete(id)
    this.#retryAt.delete(id)
  }

  /** What makes the jobs of one pick one row in Incoming. */
  #groupOf(job: Job): Pick<Report, 'group'> {
    const pack = job.packId && this.#jobs.pack(job.packId)
    return pack && pack.isGroup ? { group: { id: pack.id, title: pack.title } } : {}
  }

  async #reportEnd(id: number) {
    const { item } = this.#jobs.get(id)
    await this.#inTurn(`report:${item.item_id}`, async () => {
      const job = this.#jobs.get(id)
      // A newer job for the item has its own report in this one's place.
      const replaced = this.#jobs.latest(item.item_id)?.id !== id
      if (job.reported || replaced || isLive(job)) {
        if (replaced) {
          this.#jobs.update(id, { reported: true })
        }
        return
      }
      const report: Report | null =
        job.state === 'cancelled'
          ? null
          : {
              state: job.state as 'complete' | 'failed',
              ...(job.message && { message: job.message }),
              ...this.#groupOf(job),
            }
      try {
        await this.#cabinet.report(item.item_id, this.#source!, report)
        this.#jobs.update(id, { reported: true })
        this.#sent.delete(id)
      } catch (e) {
        log(`${nameOf(item)}: couldn't report that it's ${job.state}: ${messageOf(e)}`)
      }
    })
  }

  async #reportAll(jobs: Job[], report: Report) {
    await Promise.all(jobs.map((job) => this.#report(job, report)))
  }

  /** Says how a job is going, if that's news or the last report is getting old. */
  async #report(job: Job, state: Report) {
    const report = { ...state, ...this.#groupOf(job) }
    const text = JSON.stringify(report)
    const last = this.#sent.get(job.id)
    if (last?.text === text && Date.now() - last.at < this.#times.repeat) {
      return
    }
    const known = await this.#inTurn(`report:${job.item.item_id}`, async () => {
      try {
        const isKnown = await this.#cabinet.report(job.item.item_id, this.#source!, report)
        this.#sent.set(job.id, { text, at: Date.now() })
        return isKnown
      } catch (e) {
        log(`${nameOf(job.item)}: couldn't report: ${messageOf(e)}`)
        return true
      }
    })
    if (!known) {
      this.#fail(job, 'It’s no longer in Media Cabinet.')
    }
  }

  #inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(key) ?? Promise.resolve()
    const turn = before.catch(() => {}).then(work)
    this.#turns.set(key, turn)
    const done = () => {
      if (this.#turns.get(key) === turn) {
        this.#turns.delete(key)
      }
    }
    turn.then(done, done)
    return turn
  }
}

/** Jobs with the same key are followed together. */
const keyOf = (job: Job) => job.packId ?? `item:${job.item.item_id}`

const namesOf = (jobs: Job[]) => jobs.map((j) => nameOf(j.item)).join(', ')

const WAITING: Report = { state: 'active', message: 'Waiting for the list of files' }

/** What to tell about a torrent that isn't done. */
export function reportOn({ state, progress, num_seeds: seeds }: TorrentInfo): Report {
  // Whole percents, as each report makes open pages refresh.
  const detail = { progress: Math.floor(progress * 100) / 100 }
  if (state === 'queuedDL') {
    return { state: 'queued' }
  }
  if (state === 'metaDL' || state === 'forcedMetaDL') {
    return WAITING
  }
  if (state === 'stoppedDL') {
    return { state: 'active', message: 'Stopped in qBittorrent', detail }
  }
  if (state === 'stalledDL' && seeds === 0) {
    return { state: 'active', message: 'No seeds', detail }
  }
  if (/^checking/.test(state)) {
    return { state: 'active', message: 'Checking the files' }
  }
  return { state: 'active', detail }
}

/** And about one file in it. */
function reportOnFile(torrent: TorrentInfo, file: TorrentFile): Report {
  if (file.progress === 1) {
    const message = torrent.download_path ? 'Waiting for the rest of the pack' : 'Downloaded'
    return { state: 'active', message, detail: { progress: 1 } }
  }
  if (file.priority === 0) {
    return { state: 'active', message: 'Left out in qBittorrent' }
  }
  return reportOn({ ...torrent, progress: file.progress })
}
