import { readFileSync } from 'node:fs'
import { Cabinet } from './cabinet.ts'
import { Connection } from './connection.ts'
import { Downloads } from './downloads.ts'
import { Jobs } from './jobs.ts'
import { addSecret, log } from './log.ts'
import { GONE, NOT_SET_UP, PluginError } from './protocol.ts'
import type { FetcherPick, Item, Series, SettingValues } from './protocol.ts'
import { itemOf, Searches } from './search.ts'
import { checkSettings, FIELDS, readSettings, type Settings } from './settings.ts'

const server = process.env.CABINET_URL?.replace(/\/+$/, '')
const token = process.env.CABINET_PLUGIN_TOKEN
if (!server || !/^https?:\/\//.test(server) || !token) {
  console.error('Set CABINET_URL, such as http://mediacabinet:8420, and CABINET_PLUGIN_TOKEN.')
  process.exit(2)
}
addSecret(token)

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const jobs = new Jobs(process.env.PLUGIN_DATA_DIR ?? 'data')
const cabinet = new Cabinet(server, token)
const downloads = new Downloads(jobs, cabinet)
const searches = new Searches()
let settings: Settings | null = null

function ready(): Settings {
  if (!settings) {
    throw new PluginError(NOT_SET_UP, 'Fill in its settings first, in Manage → Integrations.')
  }
  return settings
}

const connection = new Connection({
  server,
  token,
  hello: {
    protocol: 1,
    name: 'Prowlarr',
    version,
    capabilities: { fetcher: { search: true, cancel: true, packs: true } },
    settings: FIELDS,
  },
  methods: {
    'settings.check': async (params: { settings: SettingValues }) => ({
      errors: await checkSettings(params.settings),
    }),
    'fetcher.search': async ({ item, series }: { item: Item; series?: Series | null }) => ({
      results: await searches.search(ready().prowlarr, item, series),
    }),
    'fetcher.search_series': async ({ series, find }: { series: Series; find: number[] }) => ({
      results: await searches.searchSeries(ready().prowlarr, series, find),
    }),
    'fetcher.pick': ({ item, result_id: id, series_id: seriesId, episodes = [] }: FetcherPick) => {
      ready()
      const ids = episodes.length > 0 ? episodes.map((e) => e.item_id) : [item!.item_id]
      const left = downloads.notYet(ids, id)
      if (left.length === 0) {
        return {}
      }
      const kept = searches.get(id, item ? { itemId: item.item_id } : { seriesId: seriesId! })
      if (!kept) {
        throw new PluginError(GONE, 'That result is too old. Search again.')
      }
      const picked = left.map((itemId) => ({
        item: itemId === item?.item_id ? item : itemOf(kept.series!, itemId),
        // Without a choice it goes by the setting.
        replace: episodes.find((e) => e.item_id === itemId)?.replace ?? null,
      }))
      downloads.pick(id, kept, picked)
      return {}
    },
    'fetcher.cancel': async ({ item_id: id, group }: { item_id?: number; group?: string }) => {
      await (group == null ? downloads.cancel(id!) : downloads.cancelGroup(group))
      return {}
    },
  },
  onState: (state) => {
    settings = readSettings(state.settings)
    if (!settings) {
      log('not set up yet: fill in the settings in Manage → Integrations')
    }
    downloads.update(state.source, settings)
  },
  onRefused: (reason) => {
    log(`stopped: ${reason}`)
    process.exit(1)
  },
  tokenWorks: () => cabinet.tokenWorks(),
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    downloads.stop()
    connection.stop()
    process.exit(0)
  })
}

connection.connect()
