import { PluginError, UNREACHABLE } from './protocol.ts'

/** Something on the other side answered with an error status. */
export class StatusError extends Error {
  readonly status: number
  readonly body: string

  constructor(service: string, status: number, body: string) {
    super(`${service} answered with an error (${status}).`)
    this.status = status
    this.body = body
  }
}

export interface Options extends RequestInit {
  /** Milliseconds. */
  timeout: number
}

/**
 * Fetches, with errors an admin can read. They never have the address in them,
 * as that can hold a key.
 */
export async function request(service: string, url: string, options: Options): Promise<Response> {
  const { timeout, signal, ...rest } = options
  const limit = AbortSignal.timeout(timeout)
  let response: Response
  try {
    response = await fetch(url, {
      ...rest,
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    })
  } catch {
    const why = limit.aborted ? 'didn’t answer in time' : 'can’t be reached'
    throw new PluginError(UNREACHABLE, `${service} ${why}.`)
  }
  if (response.status >= 400) {
    const body = await response.text().catch(() => '')
    throw new StatusError(service, response.status, body.slice(0, 2000))
  }
  return response
}

export async function readJson<T>(service: string, response: Response): Promise<T> {
  let text: string
  try {
    text = await response.text()
  } catch {
    throw new PluginError(UNREACHABLE, `${service} stopped answering.`)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new PluginError(UNREACHABLE, `What’s at that address doesn’t look like ${service}.`)
  }
}
