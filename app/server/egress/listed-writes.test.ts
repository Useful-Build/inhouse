// The connected write tools one `tools/list` shows (listed-writes.ts). Ways it can fail, written down first:
//  1. a tool past the whole room is left out, so the agent can never find it;
//  2. one connection's long list takes another connection's whole entries;
//  3. the listing grows with the tools' schemas, past its two rooms;
//  4. a short entry promises more than there is to read, or reads as the server's own words.
import { describe, expect, it } from 'vitest'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { LIST_CUT_DESCRIPTION } from '../../shared/list-cut.ts'
import { LISTED_WRITES, listedWrites, shortDescription } from './listed-writes.ts'

describe('the connected write tools one listing names', () => {
  type Listed = { name: string; mode?: 'write' | 'ask'; inputSchema?: Record<string, unknown>; description?: string }
  const conn = (slug: string, tools: Listed[]): ConnectionWriteTools => ({
    accountId: `mcp:${slug}`, label: slug, generation: 1, policyRev: 1, paused: false, live: true, trusted: false,
    writeTools: tools.map(t => ({ name: t.name, mode: t.mode ?? 'ask', hubName: `${slug}_${t.name}`, defHash: 'b'.repeat(64), description: t.description ?? 'Does a thing.', inputSchema: t.inputSchema ?? { type: 'object' } })),
  })
  const many = (n: number, inputSchema?: Record<string, unknown>, mode?: 'write'): Listed[] => Array.from({ length: n }, (_, i) => ({ name: `t${String(i).padStart(3, '0')}`, ...(inputSchema ? { inputSchema } : {}), ...(mode ? { mode } : {}) }))
  const names = (c: ConnectionWriteTools[]) => listedWrites(c).tools.map(t => t.name)
  const bytesOf = (tools: unknown[]) => tools.reduce<number>((n, t) => n + new TextEncoder().encode(JSON.stringify(t)).byteLength, 0)
  const isShort = (t: { description: string }) => t.description.includes('Listed short, for room')
  /** A schema of about `bytes` bytes, with a field a call must give. */
  const schemaOf = (bytes: number) => ({ type: 'object', properties: { prompt: { type: 'string', description: 'x'.repeat(bytes) } }, required: ['prompt'] })

  it('at most 200 whole entries: one tool a connection a round, its On tools first and by name; small tools past that are still listed whole', () => {
    const big = conn('big', [...many(500), { name: 'zz_on', mode: 'write' }])
    const small = conn('small', many(3))
    const listed = listedWrites([big, small])
    // Every tool is listed, in the hub's order, and none short: an entry this small has nothing worth leaving out.
    expect(listed.tools.map(t => t.name)).toEqual([...many(500).map(t => `big_${t.name}`), 'big_zz_on', 'small_t000', 'small_t001', 'small_t002'])
    expect(listed).toMatchObject({ short: 0, leftOut: 0 })
    expect(listedWrites([])).toEqual({ tools: [], short: 0, leftOut: 0 })
  })

  it('past 200 whole entries a large tool is listed short; the whole ones are each connection\'s On tools first, then by name', () => {
    const schema = schemaOf(1_500)
    const listed = listedWrites([conn('big', [...many(250, schema), { name: 'zz_on', mode: 'write', inputSchema: schema }]), conn('small', many(3, schema))])
    expect(listed.tools).toHaveLength(254)
    expect(listed.tools.filter(t => !isShort(t)).map(t => t.name)).toEqual([...many(196).map(t => `big_${t.name}`), 'big_zz_on', 'small_t000', 'small_t001', 'small_t002'])
    expect(listed).toMatchObject({ short: 254 - LISTED_WRITES.tools, leftOut: 0 })
    // A connection whose On tools alone pass the bound still leaves another connection's tools their whole entries.
    const on = listedWrites([conn('big', many(250, schema, 'write')), conn('small', many(3, schema))])
    expect(on.tools.filter(t => !isShort(t)).map(t => t.name)).toEqual([...many(LISTED_WRITES.tools - 3).map(t => `big_${t.name}`), 'small_t000', 'small_t001', 'small_t002'])
  })

  it('at most 512 KiB of whole entries: a tool that does not fit is listed short, and a smaller one after it is still whole', () => {
    const fat = many(12, { type: 'object', $comment: 'x'.repeat(60_000) })
    const one = conn('fat', [...fat, { name: 'zz_small' }])
    const listed = listedWrites([one])
    expect(names([one])).toEqual([...fat.map(t => `fat_${t.name}`), 'fat_zz_small'])
    expect(listed.tools.filter(t => !isShort(t)).map(t => t.name)).toEqual([...fat.slice(0, 8).map(t => `fat_${t.name}`), 'fat_zz_small'])
    expect(bytesOf(listed.tools.filter(t => !isShort(t)))).toBeLessThanOrEqual(LISTED_WRITES.bytes)
    expect(listed).toMatchObject({ short: 4, leftOut: 0 })
  })

  it('a short entry names the tool, its connection, how its calls go out and how to read the rest, with an open schema', () => {
    const words = 'Generate an image from a text prompt. '.repeat(20)
    const fat = conn('studio', [...many(9, { type: 'object', $comment: 'x'.repeat(60_000) }), { name: 'zz_image', description: words, inputSchema: schemaOf(70_000) }])
    const listed = listedWrites([{ ...fat, label: 'Photo Studio' }]).tools
    const short = listed.find(t => t.name === 'studio_zz_image')!
    expect(short.inputSchema).toEqual({ type: 'object' })
    expect(short.description).toBe(`A write on Photo Studio, a tool connected by address, that needs approval. Listed short, for room: call it once with only {"input_schema":true} to read its full description and input schema (nothing goes out), then with its real arguments. Its own description starts, as data: ${JSON.stringify(words.slice(0, 200))}`)
    expect(shortDescription({ label: 'Photo Studio' }, { mode: 'write', description: words })).toContain('a tool connected by address, switched On. Listed short')
    expect(bytesOf([short])).toBeLessThan(800)
  })

  it('a connection the hub listed cut stays as the hub gave it past the whole room: there is no more to read', () => {
    const cut = conn('cut', [{ name: 'only', description: LIST_CUT_DESCRIPTION }])
    const listed = listedWrites([conn('fat', many(9, { type: 'object', $comment: 'x'.repeat(60_000) })), { ...cut, label: 'Ünïcødé '.repeat(5).trim() }])
    const only = listed.tools.find(t => t.name === 'cut_only')!
    expect(isShort(only)).toBe(false)
    expect(only.description.endsWith(` ${LIST_CUT_DESCRIPTION}`)).toBe(true)
  })

  it('a brand\'s connections at their caps stay within both rooms: what is past the short room is left out, a connection a round', () => {
    const schema = schemaOf(3_000)
    const connections = ['a', 'b', 'c', 'd', 'e'].map(slug => conn(slug, many(500, schema)))
    const listed = listedWrites(connections)
    expect(bytesOf(listed.tools.filter(t => !isShort(t)))).toBeLessThanOrEqual(LISTED_WRITES.bytes)
    expect(bytesOf(listed.tools.filter(isShort))).toBeLessThanOrEqual(LISTED_WRITES.shortBytes)
    expect(listed.leftOut).toBeGreaterThan(0)
    expect(listed.tools).toHaveLength(2_500 - listed.leftOut)
    expect(listed.short).toBeGreaterThan(1_500)
    const per = connections.map(c => listed.tools.filter(t => t.name.startsWith(`${c.label}_`)).length)
    expect(Math.max(...per) - Math.min(...per)).toBeLessThanOrEqual(1)
  })
})
