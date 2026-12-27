// Probes for scripts/check-workers-safety.mjs: each case plants a real Cloudflare Workers or Durable Object failure
// mode and confirms the checker catches the broken version and passes the fixed version.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkFile } from './check-workers-safety.mjs'

const script = fileURLToPath(new URL('./check-workers-safety.mjs', import.meta.url))

describe('check-workers-safety AST rules', () => {
  test('unconsumed-body catches early return after bucket.get without body.cancel and passes when cancelled', () => {
    const broken = `
      export async function writeChunk(bucket: R2Bucket, key: string, expected: string) {
        const o = await bucket.get(key)
        if (!o) return null
        if (o.etag !== expected) return null
        return await o.text()
      }
    `
    const hits = checkFile('server/egress/store.ts', broken)
    expect(hits.map(h => h.rule)).toEqual(['unconsumed-body'])

    const fixed = `
      export async function writeChunk(bucket: R2Bucket, key: string, expected: string) {
        const o = await bucket.get(key)
        if (!o) return null
        if (o.etag !== expected) { await o.body.cancel(); return null }
        return await o.text()
      }
    `
    expect(checkFile('server/egress/store.ts', fixed)).toEqual([])
  })

  test('rpc-bind catches .bind() on stub methods while allowing SQL prepare().bind() and Proxy .bind(target)', () => {
    const broken = `
      export function wire(d: { rpc: { askNoted: (id: string) => Promise<void> } }) {
        return d.rpc.askNoted.bind(d.rpc)
      }
    `
    expect(checkFile('server/do/brand-agent/core.ts', broken).map(h => h.rule)).toEqual(['rpc-bind'])

    const fixed = `
      export function wire(d: { rpc: { askNoted: (id: string) => Promise<void> }; db: D1Database }) {
        const q = d.db.prepare('SELECT 1 WHERE id = ?').bind('a')
        const p = new Proxy(d.db, { get(target, prop) { const v = Reflect.get(target, prop); return typeof v === 'function' ? v.bind(target) : v } })
        return { q, p, run: (id: string) => d.rpc.askNoted(id) }
      }
    `
    expect(checkFile('server/do/brand-agent/core.ts', fixed)).toEqual([])
  })

  test('stream-concat-search catches O(N^2) string accumulation searched inside a reader loop', () => {
    const broken = `
      export async function readEvents(reader: ReadableStreamDefaultReader<string>) {
        let buf = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buf += value
          const at = buf.indexOf('\\n\\n')
          if (at >= 0) buf = buf.slice(at + 2)
        }
      }
    `
    expect(checkFile('hub/connectors/mcp/stream.ts', broken).map(h => h.rule)).toEqual(['stream-concat-search'])

    const fixed = `
      export async function readEvents(reader: ReadableStreamDefaultReader<string>) {
        const chunks: string[] = []
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
        }
        return chunks.join('')
      }
    `
    expect(checkFile('hub/connectors/mcp/stream.ts', fixed)).toEqual([])
  })

  test('mutable-module-state catches top-level let and mutated Map/Set in Workers and ignores read-only constants', () => {
    const broken = `
      let overrideMs = 0
      const issued = new Map<string, string>()
      export function issue(k: string, v: string) { overrideMs++; issued.set(k, v) }
    `
    expect(checkFile('server/ops/sample.ts', broken).map(h => h.rule)).toEqual([
      'mutable-module-state',
      'mutable-module-state',
    ])

    const fixed = `
      const ALLOWED = new Set(['a', 'b'])
      export function ok(k: string) { return ALLOWED.has(k) }
    `
    expect(checkFile('server/ops/sample.ts', fixed)).toEqual([])
  })

  test('double-clock-read catches two clock reads in one object literal and passes when captured once', () => {
    const broken = `
      export class Agent {
        now() { return Date.now() }
        stamp() { return { iso: new Date(this.now()).toISOString(), ms: this.now() } }
      }
    `
    expect(checkFile('server/do/brand-agent/core.ts', broken).map(h => h.rule)).toEqual(['double-clock-read'])

    const fixed = `
      export class Agent {
        now() { return Date.now() }
        stamp() { const ms = this.now(); return { iso: new Date(ms).toISOString(), ms } }
      }
    `
    expect(checkFile('server/do/brand-agent/core.ts', fixed)).toEqual([])
  })

  test('fetch-no-signal catches unbounded fetch in hub/scripts and allows signal or pre-built Request', () => {
    const broken = `
      export async function load(url) {
        return await fetch(url)
      }
    `
    expect(checkFile('scripts/ci-proof.mjs', broken).map(h => h.rule)).toEqual(['fetch-no-signal'])

    const fixed = `
      export async function load(url, req) {
        const a = await fetch(url, { signal: AbortSignal.timeout(5000) })
        const b = await fetch(req)
        return [a, b]
      }
    `
    expect(checkFile('scripts/ci-proof.mjs', fixed)).toEqual([])
  })

  test('CLI fails when allowlist is stale or exceeded and passes when exact', () => {
    const root = mkdtempSync(join(tmpdir(), 'workers-safety-'))
    try {
      mkdirSync(join(root, 'server'), { recursive: true })
      writeFileSync(join(root, 'server/a.ts'), 'let counter = 0\nexport const bump = () => ++counter\n')
      const allow = join(root, 'allow.json')
      writeFileSync(allow, '{}')
      const failMissing = spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' })
      expect(failMissing.status).toBe(1)

      writeFileSync(allow, JSON.stringify({ 'mutable-module-state:server/a.ts': 1 }))
      const passExact = spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' })
      expect(passExact.status).toBe(0)

      writeFileSync(allow, JSON.stringify({ 'mutable-module-state:server/a.ts': 2 }))
      const failStale = spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' })
      expect(failStale.status).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
