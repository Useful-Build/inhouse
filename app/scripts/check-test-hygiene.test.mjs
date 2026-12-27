// Probes for scripts/check-test-hygiene.mjs: each case reproduces a real past flake or test-harness failure
// and verifies the checker catches the broken version and passes the fixed version.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkFile } from './check-test-hygiene.mjs'

const script = fileURLToPath(new URL('./check-test-hygiene.mjs', import.meta.url))

describe('check-test-hygiene AST rules', () => {
  test('hook-in-property catches afterEach registered inside fc.property and passes at top level', () => {
    const broken = `
      fc.assert(fc.property(fc.integer(), n => {
        afterEach(() => {})
        expect(n).toBe(n)
      }))
    `
    expect(checkFile('server/a.property.test.ts', broken).map(h => h.rule)).toEqual(['hook-in-property'])

    const fixed = `
      afterEach(() => {})
      fc.assert(fc.property(fc.integer(), n => { expect(n).toBe(n) }))
    `
    expect(checkFile('server/a.property.test.ts', fixed)).toEqual([])
  })

  test('unseeded-random catches Math.random and crypto.randomUUID inside *.property.test.ts', () => {
    const broken = `
      const id = () => Math.random().toString(36)
      const req = crypto.randomUUID()
    `
    expect(checkFile('server/a.property.test.ts', broken).map(h => h.rule)).toEqual([
      'unseeded-random',
      'unseeded-random',
    ])

    const fixed = `
      let seq = 0
      const id = () => 'id-' + (++seq)
    `
    expect(checkFile('server/a.property.test.ts', fixed)).toEqual([])
  })

  test('float-layout-equality catches raw boundingBox toBe/toEqual and allows Math.round or toBeCloseTo', () => {
    const broken = `
      await expect.poll(async () => (await el.boundingBox())?.y).toBe(before.y)
    `
    expect(checkFile('e2e/sample.spec.ts', broken).map(h => h.rule)).toEqual(['float-layout-equality'])

    const fixed = `
      await expect.poll(async () => Math.round((await el.boundingBox())?.y ?? 0)).toBe(Math.round(before.y))
      await expect.poll(async () => (await el.boundingBox())?.y).toBeCloseTo(before.y, 0)
      await expect.poll(async () => await el.boundingBox()).not.toBe(null)
    `
    expect(checkFile('e2e/sample.spec.ts', fixed)).toEqual([])
  })

  test('non-retrying-visibility catches if (await loc.isVisible()) and passes web-first expect', () => {
    const broken = `
      if (await btn.isVisible()) await btn.click()
    `
    expect(checkFile('e2e/sample.spec.ts', broken).map(h => h.rule)).toEqual(['non-retrying-visibility'])

    const fixed = `
      await expect(btn).toBeVisible()
      await btn.click()
    `
    expect(checkFile('e2e/sample.spec.ts', fixed)).toEqual([])
  })

  test('wall-clock-extra catches new Date().getTime(), Date.now() - this.start, and Date.now() deadline loops', () => {
    const broken = `
      const t = new Date().getTime()
      const elapsed = Date.now() - this.start
      while (Date.now() < deadline) {}
    `
    expect(checkFile('server/a.test.ts', broken).map(h => h.rule)).toEqual([
      'wall-clock-extra',
      'wall-clock-extra',
      'wall-clock-extra',
    ])

    const fixed = `
      const fixedNow = Date.now()
      expect(fixedNow).toBeGreaterThan(0)
    `
    expect(checkFile('server/a.test.ts', fixed)).toEqual([])
  })

  test('proxy-unbound-method catches Proxy get returning Reflect.get directly and allows bound methods', () => {
    const broken = `
      export const wrap = (db: D1Database) => new Proxy(db, {
        get(target, prop, receiver) { return Reflect.get(target, prop, receiver) }
      })
    `
    expect(checkFile('server/db/proxy.ts', broken).map(h => h.rule)).toEqual(['proxy-unbound-method'])

    const fixed = `
      export const wrap = (db: D1Database) => new Proxy(db, {
        get(target, prop, receiver) {
          const v = Reflect.get(target, prop, receiver)
          return typeof v === 'function' ? v.bind(target) : v
        }
      })
    `
    expect(checkFile('server/db/proxy.ts', fixed)).toEqual([])
  })

  test('CLI fails when allowlist is exceeded or stale and passes when exact', () => {
    const root = mkdtempSync(join(tmpdir(), 'test-hygiene-'))
    try {
      mkdirSync(join(root, 'e2e'), { recursive: true })
      writeFileSync(join(root, 'e2e/a.spec.ts'), 'if (await x.isVisible()) await x.click()\n')
      const allow = join(root, 'allow.json')
      writeFileSync(allow, '{}')
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)

      writeFileSync(allow, JSON.stringify({ 'non-retrying-visibility:e2e/a.spec.ts': 1 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(0)

      writeFileSync(allow, JSON.stringify({ 'non-retrying-visibility:e2e/a.spec.ts': 2 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
