// The log, and keeping secrets out of it and out of what admins see.

const secrets = new Set<string>()

/** Values never to show, wherever they turn up. */
export function addSecret(value: unknown) {
  if (typeof value === 'string' && value.length >= 6) {
    secrets.add(value)
    secrets.add(encodeURIComponent(value))
  }
}

export function redact(text: string): string {
  for (const secret of secrets) {
    text = text.replaceAll(secret, '…')
  }
  return text.replace(/\b(api_?key|passkey|authkey|torrent_pass|token)=[^&\s"']+/gi, '$1=…')
}

export function log(text: string) {
  console.log(`${new Date().toISOString()} ${redact(text)}`)
}

/** Only with PLUGIN_DEBUG=1. */
export function debug(text: string) {
  if (process.env.PLUGIN_DEBUG === '1') {
    log(text)
  }
}

export const messageOf = (error: unknown) =>
  redact(error instanceof Error ? error.message : String(error))
