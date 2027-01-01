import { isAbsolute } from 'node:path/posix'
import { addSecret, messageOf } from './log.ts'
import * as prowlarr from './prowlarr.ts'
import type { SettingValues } from './protocol.ts'
import * as qbittorrent from './qbittorrent.ts'

export const FIELDS = [
  {
    key: 'prowlarr_url',
    type: 'text',
    label: 'Prowlarr address',
    help: 'As the plugin reaches it, such as http://prowlarr:9696.',
    required: true,
  },
  {
    key: 'prowlarr_api_key',
    type: 'secret',
    label: 'Prowlarr API key',
    help: 'In Prowlarr: Settings → General.',
    required: true,
  },
  {
    key: 'qbittorrent_url',
    type: 'text',
    label: 'qBittorrent address',
    help: 'Version 5.2 or newer.',
    required: true,
  },
  {
    key: 'qbittorrent_api_key',
    type: 'secret',
    label: 'qBittorrent API key',
    help: 'In qBittorrent: Options → Web UI.',
    required: true,
  },
  {
    key: 'category',
    type: 'text',
    label: 'Category in qBittorrent',
    help: 'Given to the torrents it adds. Set a folder for it in qBittorrent to keep them apart.',
    default: 'media-cabinet',
  },
  {
    key: 'path_from',
    type: 'text',
    label: 'Downloads folder in qBittorrent',
    help: 'Only when Media Cabinet sees that folder at another path. Then fill in both.',
  },
  { key: 'path_to', type: 'text', label: 'The same folder in Media Cabinet' },
  {
    key: 'replace',
    type: 'switch',
    label: 'Replace the old file',
    help: 'When off, a new file is added next to the one that’s there.',
    default: false,
  },
]

export interface Settings {
  prowlarr: { url: string; key: string }
  qbittorrent: { url: string; key: string }
  category: string
  /** Without a slash at the end. Empty when both see the same paths. */
  pathFrom: string
  pathTo: string
  replace: boolean
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const noSlash = (value: string) => (value === '/' ? value : value.replace(/\/+$/, ''))

/** Null while something required is missing: a new plugin has no settings yet. */
export function readSettings(values: SettingValues): Settings | null {
  const settings = {
    prowlarr: { url: noSlash(text(values.prowlarr_url)), key: text(values.prowlarr_api_key) },
    qbittorrent: {
      url: noSlash(text(values.qbittorrent_url)),
      key: text(values.qbittorrent_api_key),
    },
    category: text(values.category),
    pathFrom: noSlash(text(values.path_from)),
    pathTo: noSlash(text(values.path_to)),
    replace: values.replace === true,
  }
  addSecret(settings.prowlarr.key)
  addSecret(settings.qbittorrent.key)
  const { prowlarr: p, qbittorrent: q } = settings
  return p.url && p.key && q.url && q.key ? settings : null
}

const isWebAddress = (value: string) =>
  URL.canParse(value) && /^https?:$/.test(new URL(value).protocol)

/** What's wrong with settings, by key. */
export async function checkSettings(values: SettingValues): Promise<Record<string, string>> {
  const errors: Record<string, string> = {}
  const settings = readSettings(values)
  if (!settings) {
    // The server has seen to `required`, so what's missing is only spaces.
    return { prowlarr_url: 'Both addresses and both keys are needed.' }
  }

  const service = async (
    name: 'prowlarr' | 'qbittorrent',
    check: (at: Settings['prowlarr']) => Promise<{ key?: string; url?: string } | null>,
  ) => {
    if (!isWebAddress(settings[name].url)) {
      errors[`${name}_url`] = 'It has to start with http:// or https://.'
      return
    }
    try {
      const wrong = await check(settings[name])
      if (wrong?.key) {
        errors[`${name}_api_key`] = wrong.key
      } else if (wrong?.url) {
        errors[`${name}_url`] = wrong.url
      }
    } catch (e) {
      errors[`${name}_url`] = messageOf(e)
    }
  }
  await Promise.all([
    service('prowlarr', prowlarr.check),
    service('qbittorrent', qbittorrent.check),
  ])

  if (/[\\]|^\/|\/$|\/\//.test(settings.category)) {
    errors.category = 'qBittorrent doesn’t allow this name.'
  }
  for (const [key, own, other] of [
    ['path_from', settings.pathFrom, settings.pathTo],
    ['path_to', settings.pathTo, settings.pathFrom],
  ] as const) {
    if (own && !isAbsolute(own)) {
      errors[key] = 'It has to be a full path, starting with /.'
    } else if (!own && other) {
      errors[key] = 'Fill in both folders, or neither.'
    }
  }
  return errors
}

/** A path as Media Cabinet sees it. Null if it's outside the folder in the settings. */
export function mapPath(path: string, { pathFrom, pathTo }: Settings): string | null {
  if (!pathFrom) {
    return path
  }
  const base = pathFrom === '/' ? '' : pathFrom
  if (!path.startsWith(`${base}/`)) {
    return null
  }
  return `${pathTo === '/' ? '' : pathTo}${path.slice(base.length)}`
}
