// The Dynamic Worker's code and the checks on what comes back. Plain logic so the Node
// project tests it.
// - Two modules: `user.js` is the model's function body inside `export default async (shop, tools) => { ... }`;
//   `script.js` is fixed (`CODE_WRAPPER`), imports it and returns JSON.stringify of its result. Workers forbid code
//   generation from strings, so the code is module source, never evaluated at runtime.
// - `tools` is a Proxy built by that constant preamble over the one RpcTarget: `tools.<server>.<tool>(args)` becomes
//   `call(server, tool, args)`, so nothing about which tools exist is in the module.
// - The id is `cr1-` + SHA-256 of `code_run`, CODE_WRAPPER_VERSION, the acting person and the code (the loader's "same id,
//   same code" rule, and the pricing's count per id): never a run id, a connection, a time or a random value. The person is
//   in it so runs by different people never share a warm sandbox; runs with no person share one of their own. Nothing per
//   call is in `env`.
// - The hub trusts nothing the sandbox returns: a string of at most MAX_RETURN_BYTES (UTF-8), parsed here. The wrapper
//   refuses a non-string or over-long return before it crosses; the hub's check stays.
import { COMPATIBILITY_DATE, MAX_ERROR_CHARS, MAX_RETURN_BYTES } from './caps'
import { sha256Hex } from '../connections/hash'

export const BAD_RETURN = 'script must return a small JSON value'

export const CODE_WRAPPER_VERSION = 2

/**
 * code_run's fixed wrapper. `shop` and `tools` are built here, never from anything per call: `api` is the RpcTarget
 * (run.ts `CodeBinding`), and the Proxies answer every name, so a script's id doesn't depend on which tools exist. `then`
 * is never a tool (so awaiting `tools` or a server doesn't call one).
 */
export const CODE_WRAPPER = `import { WorkerEntrypoint } from 'cloudflare:workers'
import script from './user.js'

function toolsOf(api) {
  const servers = new Map()
  const serverOf = server => {
    const fns = new Map()
    return new Proxy(Object.create(null), {
      get(_, tool) {
        if (typeof tool !== 'string' || tool === 'then') return undefined
        let fn = fns.get(tool)
        if (!fn) {
          fn = args => api.call(server, tool, args === undefined ? {} : args)
          fns.set(tool, fn)
        }
        return fn
      },
    })
  }
  return new Proxy(Object.create(null), {
    get(_, server) {
      if (typeof server !== 'string' || server === 'then') return undefined
      let s = servers.get(server)
      if (!s) {
        s = serverOf(server)
        servers.set(server, s)
      }
      return s
    },
  })
}

export class Script extends WorkerEntrypoint {
  async run(api) {
    const shop = { graphql: (query, variables) => api.graphql(query, variables) }
    const result = await script(shop, toolsOf(api))
    const s = JSON.stringify(result === undefined ? null : result)
    // A big or non-string return never crosses into the hub (which checks again).
    if (typeof s !== 'string' || s.length > ${MAX_RETURN_BYTES}) throw new Error('${BAD_RETURN}')
    return s
  }
}

export default {
  fetch() {
    return new Response(null, { status: 404 })
  },
}
`

export const codeUserModule = (code: string): string => `export default async (shop, tools) => {\n${code}\n}\n`


/**
 * code_run's loader id: a pure function of CODE_WRAPPER_VERSION, the scope's acting person and the code. The person is
 * written as JSON (`null` for none): one line whatever the member id holds, so no person and code read as another pair.
 */
export const codeScriptId = async (code: string, actingMemberId: string | undefined): Promise<string> =>
  `cr1-${await sha256Hex(`code_run\n${CODE_WRAPPER_VERSION}\n${JSON.stringify(actingMemberId ?? null)}\n${code}`)}`

/** The first 12 hex of the id's hash, for the log line: the same code run by two people logs two hashes. */
export const codeHashForLog = (id: string): string => id.slice(4, 16)

/** code_run's WorkerCode: the same sandbox (no network, nothing in env), its own wrapper. */
export const codeWorkerCode = (code: string): WorkerLoaderWorkerCode => ({
  compatibilityDate: COMPATIBILITY_DATE,
  mainModule: 'script.js',
  modules: { 'script.js': CODE_WRAPPER, 'user.js': codeUserModule(code) },
  // fetch() and connect() throw (Dynamic Workers egress control).
  globalOutbound: null,
  env: {},
})

export type ReadReturn = { ok: true; value: unknown } | { ok: false }

/** The sandbox's return value: a string, at most MAX_RETURN_BYTES, checked before JSON.parse. Anything else fails. */
export function readReturn(v: unknown): ReadReturn {
  if (typeof v !== 'string') return { ok: false }
  // A UTF-16 length over the cap is over it in UTF-8 too: skip encoding a huge string.
  if (v.length > MAX_RETURN_BYTES || new TextEncoder().encode(v).byteLength > MAX_RETURN_BYTES) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(v) as unknown }
  } catch {
    return { ok: false }
  }
}

/** A script failure as the model sees it: `<name>: <message>`, at most MAX_ERROR_CHARS. Only string fields are read. */
export function errorText(e: unknown): string {
  let name = 'Error'
  let message = 'script failed'
  if (typeof e === 'object' && e !== null) {
    try {
      const n = (e as { name?: unknown }).name
      const m = (e as { message?: unknown }).message
      if (typeof n === 'string' && n.length > 0) name = n
      if (typeof m === 'string') message = m
    } catch {
      // A getter that throws: keep the fixed text.
    }
  }
  const text = `${name}: ${message}`
  return text.length > MAX_ERROR_CHARS ? text.slice(0, MAX_ERROR_CHARS) : text
}
