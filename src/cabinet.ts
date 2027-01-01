// Media Cabinet's HTTP API: reports and imports. See docs/http-api.md.

import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { request, StatusError } from './http.ts'
import type { Report } from './protocol.ts'

export interface ImportRequest {
  path: string
  /** An item, or a series with `episodes`. */
  item: string
  episodes?: string[]
  mode: 'hardlink'
  replace: boolean
}

export type ImportAnswer =
  | { status: number; error: string | null; path: string | null }
  /** No answer. `sent` is whether the server may have got it. */
  | { sent: boolean }

export class Cabinet {
  readonly #server: string
  readonly #token: string

  constructor(server: string, token: string) {
    this.#server = server
    this.#token = token
  }

  /** `report` replaces the last one; null removes it. False if there's no such item. */
  async report(itemId: number, source: string, report: Report | null): Promise<boolean> {
    const url = `${this.#server}/api/items/${itemId}/acquisition/${encodeURIComponent(source)}`
    try {
      await request('Media Cabinet', url, {
        method: report ? 'PUT' : 'DELETE',
        headers: {
          authorization: `Bearer ${this.#token}`,
          'content-type': 'application/json',
        },
        body: report && JSON.stringify(report),
        timeout: 7000,
      })
      return true
    } catch (e) {
      if (e instanceof StatusError && e.status === 404) {
        return false
      }
      throw e
    }
  }

  /** Whether the server takes the token. Null if it can't be asked. */
  async tokenWorks(): Promise<boolean | null> {
    try {
      await request('Media Cabinet', `${this.#server}/api/wanted?limit=1`, {
        headers: { authorization: `Bearer ${this.#token}` },
        timeout: 7000,
      })
      return true
    } catch (e) {
      return e instanceof StatusError && e.status === 401 ? false : null
    }
  }

  /**
   * Hands a file over. The answer comes when it's in place, which for a copy
   * can take longer than `fetch` waits, so this doesn't use it.
   */
  import(body: ImportRequest): Promise<ImportAnswer> {
    const url = new URL(`${this.#server}/api/imports`)
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    return new Promise((resolve) => {
      let sent = false
      const outgoing = send(
        url,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.#token}`,
            'content-type': 'application/json',
          },
        },
        (response) => {
          let text = ''
          response.setEncoding('utf8')
          response.on('data', (chunk: string) => (text += chunk))
          response.on('error', () => resolve({ sent: true }))
          response.on('end', () => {
            let answer: { error?: string; path?: string } = {}
            try {
              answer = JSON.parse(text)
            } catch {
              // A proxy's error page, or plain text.
            }
            resolve({
              status: response.statusCode ?? 0,
              error: answer.error ?? null,
              path: answer.path ?? null,
            })
          })
        },
      )
      outgoing.on('socket', (socket) => {
        // Notices a server that went away while it was copying.
        socket.setKeepAlive(true, 60_000)
        socket.once('connect', () => (sent = true))
      })
      outgoing.on('error', () => resolve({ sent }))
      outgoing.end(JSON.stringify(body))
    })
  }
}
