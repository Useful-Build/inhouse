// The eval fixture log's source rules (Stage 1 M4-E, N51's run B): it reaches nothing but the fixtures it is given and
// the eval D1, and only the seam reads it, only on the eval hub. Ways it could fail, written down first:
//  1. the module reaches the network itself, or reads any binding but the eval D1, or names a credential;
//  2. it imports anything, so its reach grows without this test noticing;
//  3. something outside the seam imports it (the deployable graph could then reach it), or the seam sends fixture
//     requests through it without the eval D1 bound (every per-PR test hub would then change), or for hosts that aren't
//     M4-F's fixtures.
// Its behaviour on a real D1 is server/outbox/eval-fixtures.test.ts's; the seam on workerd is eval-fixtures.eval.workers.test.ts's.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EVAL_FIXTURES_CANARY } from './eval-fixtures'

const hub = join(import.meta.dirname, '..')
const src = (rel: string): string => readFileSync(join(import.meta.dirname, rel), 'utf8')
const code = (text: string) => text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

describe('the eval fixture log reaches nothing of its own (failures 1 and 2)', () => {
  const mod = code(src('./eval-fixtures.ts'))
  it('makes no outside request but the fixtures\' own fetch it is given', () => {
    expect([...mod.matchAll(/(\w+)\.fetch\(/g)].map(m => m[1])).toEqual(['fixtures'])
    // The interface's own declaration aside, `fetch(` appears only as the fixtures' method.
    const body = mod.replace(/^\s+fetch\(req: Request\): Promise<Response>$/m, '')
    expect(body).not.toMatch(/(?<!\.)\bfetch\(/)
    for (const needle of ['connect(', 'WebSocket', 'XMLHttpRequest', 'import(']) expect(mod).not.toContain(needle)
  })
  it('reads no binding but EVAL_WRITE_LOG, and names no credential', () => {
    expect([...mod.matchAll(/env\??\.([A-Za-z_]+)/g)].map(m => m[1])).toEqual([])
    expect(mod).toContain('EVAL_WRITE_LOG?: D1Database')
    expect(mod).not.toMatch(/secret|token|password|signin|client_?id/i)
  })
  it('imports nothing', () => {
    expect([...mod.matchAll(/\bfrom\s+'([^']+)'/g)]).toEqual([])
    expect(mod).not.toMatch(/\bimport\s/)
  })
  it('touches only its two tables', () => {
    expect([...new Set([...mod.matchAll(/(?:FROM|INTO|UPDATE) (\w+)/g)].map(m => m[1]))].sort()).toEqual(['eval_fixture_log', 'eval_fixture_switch'])
    expect(mod).not.toMatch(/\b(DELETE|DROP|CREATE|ALTER)\b/)
  })
  it('the canary is the value check-hub-build.mjs reads', () => {
    expect(EVAL_FIXTURES_CANARY).toBe('INHOUSE_EVAL_FIXTURES_CANARY_8c3f')
  })
})

describe('only the seam reads it, only on the eval hub (failure 3)', () => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(d =>
    d.name === 'node_modules' ? [] : d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)])
  it('no hub module but the seam imports it', () => {
    const importers = walk(hub)
      .filter(f => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
      .filter(f => /from '[./]*(?:testing\/)?eval-fixtures'/.test(readFileSync(f, 'utf8')))
      .map(f => relative(hub, f))
    expect(importers).toEqual(['testing/index.ts'])
  })
  it('the seam sends a request through it only with the eval D1 bound, and only for the fixtures\' hosts', () => {
    const seam = code(src('./index.ts'))
    expect(seam).toContain('const evalDb = (env as (Env & EvalFixturesEnv) | undefined)?.EVAL_WRITE_LOG')
    expect(seam).toContain('if (evalDb && MCP_FIXTURE_HOSTS.includes(host)) return evalFixtureFetch(evalDb, mcpFixtures, evalSwitched, req)')
    expect(seam.match(/evalFixtureFetch\(/g)).toHaveLength(1)
  })
})
