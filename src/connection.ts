// The WebSocket to Media Cabinet: JSON-RPC, `hello`, and connecting again.

import { log, messageOf } from './log.ts'
import { OTHER, PluginError, type PluginState } from './protocol.ts'

type Method = (params: any) => unknown

interface Options {
  server: string
  token: string
  hello: object
  methods: Record<string, Method>
  onState: (state: PluginState) => void
  /** The server won't have this plugin; trying again is no use. */
  onRefused: (reason: string) => void
  /** Called when it can't connect, to find out why. */
  tokenWorks: () => Promise<boolean | null>
}

const LONGEST_WAIT = 60_000
/** The server's pings can't be seen from here, so it asks something itself. */
const ALIVE_EVERY = 60_000
const ALIVE_WITHIN = 20_000

interface Message {
  id?: number
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string }
}

export class Connection {
  readonly #options: Options
  #socket: WebSocket | null = null
  #wait = 1000
  #stopped = false

  constructor(options: Options) {
    this.#options = options
  }

  stop() {
    this.#stopped = true
    this.#socket?.close(1000)
  }

  connect() {
    const { server, token, hello } = this.#options
    // Node's own WebSocket takes headers; the types only know a browser's.
    const socket = new WebSocket(`${server.replace(/^http/, 'ws')}/api/plugin/connect`, {
      headers: { authorization: `Bearer ${token}` },
    } as unknown as string[])
    this.#socket = socket
    let opened = false
    let closed = false
    let nextId = 2
    let quiet: NodeJS.Timeout | undefined
    let alive: NodeJS.Timeout | undefined

    const send = (message: object) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ jsonrpc: '2.0', ...message }))
      }
    }

    const ended = (code: number, reason: string) => {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(quiet)
      clearInterval(alive)
      if (!this.#stopped) {
        void this.#again(opened, code, reason)
      }
    }

    socket.onopen = () => {
      opened = true
      send({ id: 1, method: 'hello', params: hello })
      alive = setInterval(() => {
        // Not a method it has, but "method not found" is an answer too.
        send({ id: nextId++, method: 'alive' })
        clearTimeout(quiet)
        quiet = setTimeout(() => {
          // Closing waits for the other side, which isn't there.
          socket.close()
          ended(0, 'no sign of life')
        }, ALIVE_WITHIN)
      }, ALIVE_EVERY)
    }

    socket.onmessage = ({ data }) => {
      clearTimeout(quiet)
      let message: Message
      try {
        message = JSON.parse(String(data))
      } catch {
        return
      }
      if (message.method !== undefined) {
        void this.#answer(message, send)
      } else if (message.id === 1 && message.error) {
        this.#refuse(message.error.message)
      } else if (message.id === 1) {
        this.#wait = 1000
        log('connected to Media Cabinet')
        this.#options.onState(message.result as PluginState)
      }
    }

    socket.onerror = () => {}
    // Also called when connecting fails.
    socket.onclose = ({ code, reason }) => ended(code, reason)
  }

  async #answer({ id, method, params }: Message, send: (message: object) => void) {
    if (method === 'plugin.updated') {
      this.#options.onState(params as PluginState)
      return
    }
    if (id === undefined) {
      return
    }
    const run = Object.hasOwn(this.#options.methods, method!) && this.#options.methods[method!]
    if (!run) {
      send({ id, error: { code: -32601, message: 'method not found' } })
      return
    }
    try {
      send({ id, result: await run(params) })
    } catch (e) {
      const message = messageOf(e)
      if (!(e instanceof PluginError)) {
        log(`${method} failed: ${e instanceof Error ? e.stack : message}`)
      }
      send({ id, error: { code: e instanceof PluginError ? e.code : OTHER, message } })
    }
  }

  async #again(opened: boolean, code: number, reason: string) {
    if (code === 4001 || code === 4003) {
      this.#refuse(reason)
      return
    }
    if (!opened && (await this.#options.tokenWorks()) === false) {
      this.#refuse('the token doesn’t work')
      return
    }
    log(`not connected${reason ? ` (${reason})` : ''}; trying again in ${this.#wait / 1000} s`)
    setTimeout(() => {
      if (!this.#stopped) {
        this.connect()
      }
    }, this.#wait)
    this.#wait = Math.min(this.#wait * 2, LONGEST_WAIT)
  }

  #refuse(reason: string) {
    this.stop()
    this.#options.onRefused(reason)
  }
}
