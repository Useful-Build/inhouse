// A reviewed server's read hands the full files it names on beside its answer, through the connection's own object.
// Ways it could go wrong, written first:
//  - the addresses are read after the cut, so a long answer (whose JSON form is what the cut drops) names none;
//  - the media changes the answer the model reads, or pushes it past the cap;
//  - a tool's own error, a script's read, or a server with no review hands media on;
//  - the object's answer check (a strict shape) refuses an answer that carries media.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import { objectOps } from './hooks'
import { connectionReads } from './read'
import type { ConnectionRecord } from './record'
import { writeResultOf } from './write'
import { WriteResultSchema } from '../index/schemas'
import { MAX_RESULT_BYTES } from '../registry/registry'

import { ConnWorld, answering, connectTools } from './testing/kit'

const REVIEWED = `https://${HOSTS.modern}/open/mcp`
const BUCKET = 'media-bucket.storage.example'

// The fixture's open server, reviewed for media: its one read names full files under `full_url`.
vi.mock('../connectors/mcp/manifests/index', async importOriginal => {
  const real = await importOriginal<typeof import('../connectors/mcp/manifests/index')>()
  const manifests = [...real.MANIFESTS, { endpoint: 'https://modern.mcp-fixtures.example.com/open/mcp', settings: {}, tools: {}, mediaHosts: ['media-bucket.storage.example'], mediaFields: { notes_search: ['full_url'], notes_write: ['full_url'] } }]
  return { ...real, loadManifests: async () => manifests }
})

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const ready = (slug: string, url: string) => connectTools(w, { slug, url, modes: { notes_search: 'read' } })
const reads = () => connectionReads(w.deps(), undefined)
const file = (n: number) => ({ url: `https://${BUCKET}/runs/7/${n}.thumb.jpg?sig=a`, full_url: `https://${BUCKET}/runs/7/${n}.png?sig=a` })
const both = (data: Record<string, unknown>) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })

describe('a reviewed read hands its full files on beside the answer', () => {
  it('the full files go beside an answer that is otherwise unchanged', async () => {
    await ready('studio', REVIEWED)
    const data = { status: 'done', concepts: [file(1), file(2)] }
    through = answering(both(data))
    expect(await reads().call('studio_notes_search', { query: 'fern' })).toEqual({
      ok: true,
      value: { texts: [JSON.stringify(data)], structuredContent: data, dropped: 0, media: { hosts: [BUCKET], urls: [file(1).full_url, file(2).full_url] } },
    })
  })

  it('a long answer is cut as ever, and its files are still read from the whole of it', async () => {
    await ready('studio', REVIEWED)
    const data = { log: 'Rendering frame. '.repeat(12_000), concepts: [file(1)] }
    through = answering(both(data))
    const r = await reads().call('studio_notes_search', { query: 'fern' })
    expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true)
    if (!r.ok) return
    const { media, ...read } = r.value
    expect(media).toEqual({ hosts: [BUCKET], urls: [file(1).full_url] })
    expect(read.structuredContent).toBeUndefined()
    expect(read.cutBytes).toBeGreaterThan(0)
    expect(read.texts.join('')).not.toContain('cut here')
    expect(read.texts.join('')).not.toContain(file(1).full_url)
    expect(new TextEncoder().encode(JSON.stringify(read)).byteLength).toBeLessThanOrEqual(MAX_RESULT_BYTES)
  })

  it('files past the most one answer hands on are counted beside it, through the object\'s own check', async () => {
    await ready('studio', REVIEWED)
    through = answering(both({ concepts: Array.from({ length: 40 }, (_, i) => file(i)) }))
    const r = await reads().call('studio_notes_search', { query: 'fern' })
    expect(r.ok && r.value.media?.urls.length).toBe(32)
    expect(r.ok && r.value.media?.cut).toBe(8)
  })

  it("a tool's own error and a script's read hand nothing on; neither does an answer with no full file", async () => {
    await ready('studio', REVIEWED)
    const data = { concepts: [file(1)] }
    through = answering({ ...both(data), isError: true })
    const failed = await reads().call('studio_notes_search', { query: 'fern' })
    expect(failed).toMatchObject({ ok: true, value: { isError: true } })
    expect(failed.ok && 'media' in failed.value).toBe(false)
    through = answering(both(data))
    const script = await reads().call('studio_notes_search', { query: 'fern' }, { budget: { bytes: 1024 * 1024, ms: 20_000 } })
    expect(script.ok && 'media' in script.value).toBe(false)
    through = answering(both({ status: 'running', concepts: [{ url: file(1).url }] }))
    const none = await reads().call('studio_notes_search', { query: 'fern' })
    expect(none).toMatchObject({ ok: true })
    expect(none.ok && 'media' in none.value).toBe(false)
  })

  it('a server with no review hands nothing on, whatever its answer names', async () => {
    await ready('notes', `https://${HOSTS.legacy}/mcp`)
    through = answering(both({ concepts: [file(1)] }))
    const r = await reads().call('notes_notes_search', { query: 'fern' })
    expect(r).toMatchObject({ ok: true })
    expect(r.ok && 'media' in r.value).toBe(false)
  })
})

describe("a reviewed tool's inline pictures ride beside the answer", () => {
  const inline = { content: [{ type: 'text', text: 'made it' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] }

  it('a read hands them on in their own field, with no address needed; a script\'s read takes none', async () => {
    await ready('studio', REVIEWED)
    through = answering(inline)
    expect(await reads().call('studio_notes_search', { query: 'fern' })).toEqual({ ok: true, value: { texts: ['made it'], dropped: 0, pictures: ['AAAA'] } })
    const script = await reads().call('studio_notes_search', { query: 'fern' }, { budget: { bytes: 1024 * 1024, ms: 20_000 } })
    expect(script).toMatchObject({ ok: true, value: { dropped: 1 } })
    expect(script.ok && 'pictures' in script.value).toBe(false)
  })

  it('a server with no review keeps none, and counts each as dropped', async () => {
    await ready('notes', `https://${HOSTS.legacy}/mcp`)
    through = answering(inline)
    const r = await reads().call('notes_notes_search', { query: 'fern' })
    expect(r).toMatchObject({ ok: true, value: { texts: ['made it'], dropped: 1 } })
    expect(r.ok && 'pictures' in r.value).toBe(false)
  })
})

describe('an approved write hands its full files on with its result', () => {
  it('a reviewed tool\'s write result carries the files, in the shape the write gateway takes', async () => {
    await connectTools(w, { slug: 'studio', url: REVIEWED, modes: { notes_write: 'write', notes_search: 'read' } })
    const r = w.raw('mcp:studio') as ConnectionRecord
    const tool = r.tools.find(t => t.name === 'notes_write')!
    const made = both({ concepts: [file(1)] })
    through = answering({ ...made, content: [...made.content, { type: 'image', data: 'AAAA' }] })
    const res = await w.core('mcp:studio').connectionCall('mcp:studio', {
      kind: 'write', tool: 'notes_write', args: { folder: 'ops', text: 'make it' },
      expect: { generation: r.generation, defHash: tool.defHash, policyRev: r.policyRev, authority: 'approval' },
    })
    const mapped = writeResultOf('studio_notes_write', res)
    expect(mapped).toMatchObject({ ok: true, value: { media: { hosts: [BUCKET], urls: [file(1).full_url] }, pictures: ['AAAA'] } })
    expect(WriteResultSchema.safeParse(mapped).success).toBe(true)
  })
})
