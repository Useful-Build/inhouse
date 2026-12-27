// An in-memory stand-in for the Worker's store and files routes, behind the loopback proxy, as a `fetch`. Every request
// body is parsed through the shared protocol's schemas, so the adapters are held to the same contract W3 serves.
// Store parts are kept by part id and read back in part order, like an object store's sorted listing.
import { FileListing, LAST_PART_HEADER, StoreAppend, StoreListSubkeys, StoreLoad } from '../../../../shared/protocol/index.ts'
import type { Fetch } from '../../../src/store/adapter.ts'
import { PROBE_HEADER } from '../../../../shared/files/probe.ts'
import { PREVIEW_OF_HEADER } from '../../../../shared/files/preview.ts'
import { createHash } from 'node:crypto'
import { isTextLikeContentType } from '../../../../shared/taint/index.ts'

export const PROXY_URL = 'http://127.0.0.1:8081'

type Init = Parameters<Fetch>[1]

export type FakeEgress = {
  fetch: Fetch
  /** Parts per key (JSON of the key), by part id. */
  parts: Map<string, Map<string, unknown[]>>
  /** The chat's files by path. */
  files: Map<string, { body: Uint8Array; contentType?: string }>
  /** Deck previews by the deck's path: the PDF, its type and hash, and the deck hash it was sent for. */
  previews: Map<string, { body: Uint8Array; contentType?: string; sha256?: string; of: string }>
  /** Every request, as method and path. */
  calls: string[]
  /** Paths a GET answered 304 for (the runner held that binary file's bytes). */
  notModified: string[]
  /** Whether the listing names hashes when asked (`PROBE_HEADER`); false is a Worker from before it did. */
  listsHashes: boolean
  /** Paths a GET answered 204 for (a probe: the runner is over budget and only asked whether it may keep its copy). */
  probed: string[]
  /** Return a status to fail a request (after it's recorded), or null to serve it. */
  fail: (method: string, path: string, body: unknown) => number | null
  /** Called on every append the store accepts, before it answers (to hold one in flight). */
  onAppend: (part: string) => Promise<void> | void
  /** Accepted appends whose entries the store loses (answers 200, keeps nothing). */
  lose: Set<string>
  /** All entries stored for a key, in part order. */
  entries(key: { projectKey: string; sessionId: string; subpath?: string }): unknown[]
  /** The tool servers' lists by route (`/mcp/`, `/hub/`, `/actions/`), as `tools/list` answers them now. */
  mcpTools: Record<string, { name: string; description: string; inputSchema: Record<string, unknown> }[]>
}

/** A tool as a server lists it. */
export const listedTool = (name: string, description = 'A tool.') => ({ name, description, inputSchema: { type: 'object', properties: {} } })

const keyOf = (k: { projectKey: string; sessionId: string; subpath?: string }) => JSON.stringify([k.projectKey, k.sessionId, k.subpath ?? null])

export function fakeEgress(): FakeEgress {
  const egress: FakeEgress = {
    parts: new Map(),
    files: new Map(),
    previews: new Map(),
    calls: [],
    notModified: [],
    listsHashes: true,
    probed: [],
    fail: () => null,
    onAppend: () => {},
    lose: new Set(),
    mcpTools: { '/mcp/': [listedTool('memory_search')], '/hub/': [listedTool('shopify_orders')], '/actions/': [listedTool('shopify_update')] },
    entries(key) {
      const parts = egress.parts.get(keyOf(key))
      if (!parts) return []
      return [...parts.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([, e]) => e)
    },
    async fetch(url: string, init: Init) {
      const u = new URL(url)
      if (u.origin !== PROXY_URL) throw new Error(`not the proxy: ${u.origin}`)
      const path = u.pathname
      const method = init.method
      egress.calls.push(`${method} ${path}`)
      const text = typeof init.body === 'string' ? init.body : undefined
      const json = text === undefined ? undefined : JSON.parse(text)
      const failed = egress.fail(method, path, json)
      if (failed !== null) return new Response('{"error":"failed"}', { status: failed })

      if (method === 'POST' && path in egress.mcpTools) {
        if (json?.method !== 'tools/list') return Response.json({ jsonrpc: '2.0', id: json?.id ?? null, error: { code: -32601, message: 'not here' } })
        return Response.json({ jsonrpc: '2.0', id: json.id, result: { tools: egress.mcpTools[path] } })
      }
      if (method === 'POST' && path === '/store/append') {
        const b = StoreAppend.parse(json)
        await egress.onAppend(b.part)
        if (egress.lose.has(b.part)) return Response.json({ ok: true })
        const parts = egress.parts.get(keyOf(b.key)) ?? new Map<string, unknown[]>()
        parts.set(b.part, b.entries)
        egress.parts.set(keyOf(b.key), parts)
        return Response.json({ ok: true })
      }
      if (method === 'POST' && path === '/store/load') {
        const { key, delta } = StoreLoad.parse(json)
        if (delta === undefined) {
          const ids = [...(egress.parts.get(keyOf(key))?.keys() ?? [])].sort()
          const last = ids.at(-1)
          return Response.json({ entries: egress.parts.has(keyOf(key)) ? egress.entries(key) : null }, { headers: last === undefined ? {} : { [LAST_PART_HEADER]: last } })
        }
        // The Worker's delta load: the parts after `delta.after`, the last one's id, and a fingerprint of the parts at or
        // before `after` (all of them when it is null): their ids and contents, as the Worker's ids and etags.
        const all = [...(egress.parts.get(keyOf(key)) ?? new Map<string, unknown[]>())].sort(([a], [b]) => (a < b ? -1 : 1))
        const held = delta.after === null ? all : all.filter(([p]) => p <= delta.after!)
        const parts = delta.after === null ? all : all.filter(([p]) => p > delta.after!)
        const fingerprint = { count: held.length, digest: createHash('sha256').update(held.map(([p, e]) => `${p} ${JSON.stringify(e)}\n`).join('')).digest('hex') }
        if (parts.length === 0) return Response.json(delta.after === null ? { entries: null, last: null, fingerprint } : { entries: [], last: delta.after, fingerprint })
        return Response.json({ entries: parts.flatMap(([, e]) => e), last: parts.at(-1)![0], fingerprint })
      }
      if (method === 'POST' && path === '/store/list-subkeys') {
        const { key } = StoreListSubkeys.parse(json)
        const subkeys = [...egress.parts.keys()].map((k) => JSON.parse(k) as [string, string, string | null]).filter(([p, s, sub]) => p === key.projectKey && s === key.sessionId && sub !== null)
        return Response.json({ subkeys: subkeys.map(([, , sub]) => sub) })
      }
      if (method === 'GET' && path === '/files/') {
        // The Worker's rule: asked with the probe header, the hash of each file nothing is captured from.
        const asked = egress.listsHashes && init.headers?.[PROBE_HEADER] === '1'
        const uncaptured = (type: string | undefined) => type !== undefined && !isTextLikeContentType(type) && !type.startsWith('image/')
        return Response.json(FileListing.parse({ files: [...egress.files].map(([p, f]) => ({ path: p, bytes: f.body.length, ...(asked && uncaptured(f.contentType) ? { sha256: createHash('sha256').update(f.body).digest('hex') } : {}) })) }))
      }
      if (path.startsWith('/files/')) {
        const name = path.slice('/files/'.length).split('/').map(decodeURIComponent).join('/')
        if (method === 'GET') {
          const f = egress.files.get(name)
          if (!f) return new Response('{"error":"no such file"}', { status: 404 })
          // The Worker's rule (server/egress/files.ts): a binary file whose hash the runner names isn't sent again; a text
          // file, or one of no known type, always is.
          const held = init.headers?.['x-inhouse-sha256']
          if (held !== undefined && f.contentType !== undefined && !isTextLikeContentType(f.contentType) && held === createHash('sha256').update(f.body).digest('hex')) {
            egress.notModified.push(name)
            return new Response(null, { status: 304 })
          }
          if (init.headers?.[PROBE_HEADER] === '1') {
            egress.probed.push(name)
            return new Response(null, { status: 204 })
          }
          return new Response(f.body)
        }
        if (method === 'PUT') {
          // A stream body is read to its end, as the Worker does; its declared length must be what arrived.
          const body = init.body instanceof Uint8Array ? init.body : init.body instanceof ReadableStream ? new Uint8Array(await new Response(init.body).arrayBuffer()) : new TextEncoder().encode(String(init.body))
          if (init.body instanceof ReadableStream && Number(init.headers?.['content-length']) !== body.length) return new Response('{"error":"length_mismatch"}', { status: 400 })
          const of = init.headers?.[PREVIEW_OF_HEADER]
          if (of !== undefined) egress.previews.set(name, { body: new Uint8Array(body), contentType: init.headers?.['content-type'], sha256: init.headers?.['x-inhouse-sha256'], of })
          else egress.files.set(name, { body: new Uint8Array(body), contentType: init.headers?.['content-type'] })
          return Response.json({ ok: true })
        }
      }
      return new Response('{"error":"no such route"}', { status: 404 })
    },
  }
  return egress
}
