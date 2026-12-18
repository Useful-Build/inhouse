// What a tool's answer becomes (connectors/mcp/sdk.ts `textOf`, `sdkCallTool`), against the fixture servers in plain
// Node: a tool's own error (`isError: true`) with text is its answer, marked, never a refusal (MCP 2025-11-25
// server/tools "Error Handling": clients SHOULD give it to the model); an embedded text resource and a resource link are
// kept as text; an image, audio, a binary resource and a part the SDK's schema refuses are dropped and counted. Every
// call count is the fixture's own.
// Ways it can fail (each turns a test here red): an error's text thrown away for a bare code; an error with nothing to
// say passed on as an empty answer; a write that answered an error sent again; a kept part out of order.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { fixtures, LEGACY, MODERN } from '../../testing/fixtures/kit'
import { EraCache, sdkCallTool, type McpTarget, type SdkDeps } from './sdk'

let fx: McpFixtures
let deps: SdkDeps
const CONSOLE = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
let spies: ReturnType<typeof vi.spyOn>[]

beforeEach(() => {
  fx = fixtures()
  deps = { upstream: fx.fetch, now: () => 1_000_000, eras: new EraCache(), timeoutMs: 2_000 }
  spies = CONSOLE.map(m => vi.spyOn(console, m).mockImplementation(() => {}))
})

afterEach(() => {
  // Nothing of a server's answer, an error's text least of all, is written to the console.
  for (const [i, s] of spies.entries()) expect(s, `console.${CONSOLE[i]}`).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

const target = (endpoint: string): McpTarget => ({ endpoint, generation: 1, credential: null })
const calls = (url: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname).filter(e => e.method === 'POST' && e.rpc === 'tools/call').length
}
const def = (name: string, inputSchema: Record<string, unknown> = { type: 'object' }) => ({ name, inputSchema: inputSchema as { type: 'object' } })
const WRITE = def('notes_write', { type: 'object', properties: { folder: { type: 'string', 'x-mcp-header': 'Folder' }, text: { type: 'string' } }, required: ['folder', 'text'] })

describe("a tool's own answer: its error and its parts", () => {
  /** Each fixture's `tools/call` reaches it (the count is the fixture's), and is answered with `result` instead. */
  const answering = (result: Record<string, unknown>): SdkDeps => ({
    ...deps,
    upstream: async req => {
      const body = req.method === 'POST' ? ((await req.clone().json()) as { id?: unknown; method?: string }) : {}
      const res = await fx.fetch(req)
      if (body.method !== 'tools/call') return res
      const modern = new URL(req.url).host === new URL(MODERN).host
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { ...(modern ? { resultType: 'complete' } : {}), ...result } })
    },
  })
  const read = (d: SdkDeps, url: string) => sdkCallTool(d, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })
  const ERAS: [string, string][] = [['modern', `${MODERN}/open/mcp`], ['legacy', `${LEGACY}/mcp`]]

  it.each(ERAS)('%s: `isError: true` with text is the answer, marked, not a refusal; a plain answer carries no mark', async (_era, url) => {
    const out = await read(answering({ content: [{ type: 'text', text: 'Invalid date: must be in the future.' }], isError: true }), url)
    expect(out).toMatchObject({ kind: 'ok', isError: true, dropped: 0, result: { content: [{ type: 'text', text: 'Invalid date: must be in the future.' }] } })
    expect(calls(url)).toBe(1)
    const plain = await read(answering({ content: [{ type: 'text', text: 'fine' }], isError: false }), url)
    expect(plain.kind).toBe('ok')
    expect('isError' in plain).toBe(false)
  })

  it('a write that answers `isError` with text is an answer too: 1 POST, never sent again', async () => {
    const url = `${MODERN}/open/mcp`
    const out = await sdkCallTool(answering({ content: [{ type: 'text', text: 'Folder is locked.' }], isError: true }), target(url), { tool: WRITE, args: { folder: 'ops', text: 'x' }, mode: 'write' })
    expect(out).toMatchObject({ kind: 'ok', isError: true, result: { content: [{ type: 'text', text: 'Folder is locked.' }] } })
    expect(calls(url)).toBe(1)
  })

  it.each(ERAS)('%s: an error whose only payload is `structuredContent` goes on marked, that JSON as its text', async (_era, url) => {
    const detail = { code: 'duplicate', field: 'email' }
    const out = await read(answering({ content: [], structuredContent: detail, isError: true }), url)
    expect(out).toMatchObject({ kind: 'ok', isError: true, structured: detail, result: { content: [{ type: 'text', text: JSON.stringify(detail) }] } })
    // A plain answer's `structuredContent` is never copied into its text.
    expect(await read(answering({ content: [], structuredContent: detail }), url)).toMatchObject({ kind: 'ok', structured: detail, result: { content: [] } })
    expect(calls(url)).toBe(2)
  })

  it('an error with nothing to hand on (no part we keep as text) stays the bare tool_error', async () => {
    const url = `${MODERN}/open/mcp`
    for (const result of [{ content: [], isError: true }, { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }], isError: true }]) {
      expect(await read(answering(result), url), JSON.stringify(result)).toMatchObject({ kind: 'error', reason: 'tool_error', sent: 'unknown' })
    }
  })

  const PARTS: [string, unknown, string | null][] = [
    ['a text part', { type: 'text', text: 'plain' }, 'plain'],
    ['an embedded resource with text', { type: 'resource', resource: { uri: 'file:///notes/n1.md', mimeType: 'text/markdown', text: '# Reorder the Fern mug' } }, '# Reorder the Fern mug'],
    ['an embedded resource with bytes only', { type: 'resource', resource: { uri: 'file:///notes/n1.pdf', mimeType: 'application/pdf', blob: 'JVBERi0=' } }, null],
    ['a resource link', { type: 'resource_link', uri: 'https://notes.example/n1', name: 'Fern mug note', description: 'ignored', mimeType: 'text/html' }, 'Link: Fern mug note (https://notes.example/n1)'],
    ['an image', { type: 'image', data: 'AAAA', mimeType: 'image/png' }, null],
    ['audio', { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' }, null],
  ]
  it.each(PARTS)('%s', async (_name, part, text) => {
    const out = await read(answering({ content: [part] }), `${MODERN}/open/mcp`)
    expect(out).toMatchObject({ kind: 'ok', dropped: text === null ? 1 : 0, result: { content: text === null ? [] : [{ type: 'text', text }] } })
  })

  // Parts the SDK's own result schema refuses: the hub keeps what it reads as text and counts the rest, as it does for a
  // valid image, so one off-spec or newer part never fails the read. [part, its text, or null when it is dropped]
  const OFF_SPEC: [unknown, string | null][] = [
    [{ type: 'image', data: 'x' }, null],
    [{ type: 'image', data: 'AAAA' }, null],
    [{ type: 'image', data: 'A-_A', mimeType: 'image/png' }, null],
    [{ type: 'image', data: 'AA\nAA', mimeType: 'image/png' }, null],
    [{ type: 'future_thing' }, null],
    [{ type: 'video', data: 'AAAA' }, null],
    [{ type: 'resource' }, null],
    [{ type: 'text', text: 7 }, null],
    [null, null],
    ['text', null],
    [{ type: 'resource_link', uri: 'https://notes.example/n2' }, 'Link: https://notes.example/n2'],
    [{ type: 'resource', resource: { text: 'no uri' } }, 'no uri'],
    [{ type: 'text', text: 'for someone', annotations: { audience: ['robot'] } }, 'for someone'],
  ]
  it.each(ERAS)('%s: a part the SDK\'s own schema refuses is dropped and counted (or kept as text), never the whole answer; the cached era stays', async (_era, url) => {
    for (const [part, text] of OFF_SPEC) {
      for (const isError of [false, true]) {
        const out = await read(answering({ content: [{ type: 'text', text: 'kept' }, part], isError }), url)
        expect(out, JSON.stringify(part)).toMatchObject({ kind: 'ok', dropped: text === null ? 1 : 0, result: { content: [{ type: 'text', text: 'kept' }, ...(text === null ? [] : [{ type: 'text', text }])] } })
        expect(out.kind === 'ok' && out.isError === true, JSON.stringify(part)).toBe(isError)
        expect(deps.eras.get(new URL(url).href, 1, deps.now()), JSON.stringify(part)).not.toBeNull()
      }
    }
    // A `structuredContent` that isn't an object, or an `isError` that isn't a boolean, isn't kept: the text is.
    for (const odd of [{ structuredContent: [1, 2] }, { structuredContent: 'rows' }, { isError: 'yes' }]) {
      const out = await read(answering({ content: [{ type: 'text', text: 'kept' }], ...odd }), url)
      expect(out, JSON.stringify(odd)).toMatchObject({ kind: 'ok', dropped: 0, result: { content: [{ type: 'text', text: 'kept' }] } })
      expect(out.kind === 'ok' && ('structured' in out || 'isError' in out), JSON.stringify(odd)).toBe(false)
    }
    // The control: an answer whose `content` isn't a list is still no answer.
    expect(await read(answering({ content: 'kept' }), url)).toMatchObject({ kind: 'error', reason: 'malformed' })
  })

  it.each(ERAS)('%s: the answer\'s whole-value addresses ride beside it (`urls`), read before its parts are flattened; an error\'s never do', async (_era, url) => {
    const link = 'https://notes.example/n1'
    const answer = {
      content: [
        { type: 'resource_link', uri: link, name: 'Fern mug note' },
        { type: 'text', text: 'see https://notes.example/prose for more' },
        { type: 'text', text: JSON.stringify({ note: { url: 'https://notes.example/n2' } }) },
      ],
      structuredContent: { url: 'https://notes.example/n3', body: 'see https://notes.example/prose for more' },
    }
    const out = await read(answering(answer), url)
    expect(out).toMatchObject({ kind: 'ok', urls: [{ url: link, paths: [[{ key: 'uri', status: null }]] }, { url: 'https://notes.example/n2', paths: [[{ key: 'note', status: null }, { key: 'url', status: null }]] }, { url: 'https://notes.example/n3', paths: [[{ key: 'url', status: null }]] }] })
    // The flattened text still names the link for the model, as before.
    expect(out.kind === 'ok' && out.result.content[0]!.text).toBe('Link: Fern mug note (https://notes.example/n1)')
    expect(await read(answering({ ...answer, isError: true }), url)).toMatchObject({ kind: 'ok', isError: true, urls: [] })
    expect(await read(answering({ content: [{ type: 'text', text: 'plain' }] }), url)).toMatchObject({ kind: 'ok', urls: [] })
  })

  it('a mixed answer keeps its order: every kept part as text, the rest counted', async () => {
    const out = await read(answering({ content: PARTS.map(p => p[1]), structuredContent: { rows: 1 } }), `${LEGACY}/mcp`)
    const kept = PARTS.filter(p => p[2] !== null)
    expect(out).toMatchObject({ kind: 'ok', dropped: PARTS.length - kept.length, structured: { rows: 1 } })
    expect(out.kind === 'ok' && out.result.content.map(c => c.text)).toEqual(kept.map(p => p[2]))
  })
})
