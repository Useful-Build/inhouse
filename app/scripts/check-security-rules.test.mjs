// Probes for scripts/check-security-rules.mjs: each case plants a real past security defect and confirms
// the checker rejects the vulnerable pattern and accepts the safe alternative.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkFile } from './check-security-rules.mjs'

const script = fileURLToPath(new URL('./check-security-rules.mjs', import.meta.url))

describe('check-security-rules AST guards', () => {
  test('redos-regex catches nested quantifiers and unanchored trailing quantifiers, allows linear separator patterns', () => {
    const broken = `
      export const a = (s: string) => s.replace(/=+$/, '')
      export const b = (s: string) => /^([a-z]+)+$/.test(s)
    `
    expect(checkFile('shared/taint/tokens.ts', broken).map(h => h.rule)).toEqual(['redos-regex', 'redos-regex'])

    const fixed = `
      export const a = (s: string) => { let end = s.length; while (end > 0 && s[end - 1] === '=') end--; return s.slice(0, end) }
      export const b = (s: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)
    `
    expect(checkFile('shared/taint/tokens.ts', fixed)).toEqual([])
  })

  test('zod-record-refine catches z.record().refine() and allows z.preprocess wrapper', () => {
    const broken = `
      export const S = z.record(z.string(), z.unknown()).refine(v => Object.keys(v).length < 10)
    `
    expect(checkFile('shared/protocol/args.ts', broken).map(h => h.rule)).toEqual(['zod-record-refine'])

    const fixed = `
      export const S = z.preprocess(v => v, z.record(z.string(), z.unknown()))
    `
    expect(checkFile('shared/protocol/args.ts', fixed)).toEqual([])
  })

  test('csp-blob-url catches URL.createObjectURL in screens and allows src/lib/save-file.ts', () => {
    const broken = `
      export const imgUrl = (blob: Blob) => URL.createObjectURL(blob)
    `
    expect(checkFile('src/screens/library/Preview.tsx', broken).map(h => h.rule)).toEqual(['csp-blob-url'])
    expect(checkFile('src/lib/save-file.ts', broken)).toEqual([])
  })

  test('raw-secret-marker-regex catches inline [secret: regex outside scrub modules', () => {
    const broken = `
      export const hasMarker = (s: string) => /\\[secret:[a-z]+\\]/.test(s)
    `
    expect(checkFile('server/do/brand-agent/map-events.ts', broken).map(h => h.rule)).toEqual(['raw-secret-marker-regex'])
    expect(checkFile('server/trace/scrub-marker.ts', broken)).toEqual([])
  })

  test('substring-host-check catches raw .endsWith/.includes domain checks', () => {
    const broken = `
      export const isShop = (u: string) => u.endsWith('.myshopify.com') || u.includes('slack.com')
    `
    expect(checkFile('hub/oauth/check.ts', broken).map(h => h.rule)).toEqual([
      'substring-host-check',
      'substring-host-check',
    ])

    const fixed = `
      export const isShop = (host: string) => host === 'api.slack.com'
    `
    expect(checkFile('hub/oauth/check.ts', fixed)).toEqual([])
  })

  test('hardcoded-pack-display-name catches checking against literal Shopify in egress/outbox', () => {
    const broken = `
      export const isOff = (off: string[]) => off.includes('Shopify')
    `
    expect(checkFile('server/egress/actions.ts', broken).map(h => h.rule)).toEqual(['hardcoded-pack-display-name'])

    const fixed = `
      export const isOff = (off: string[], accountId: string) => off.includes(accountId)
    `
    expect(checkFile('server/egress/actions.ts', fixed)).toEqual([])
  })

  test('CLI fails when allowlist is exceeded or stale and passes when exact', () => {
    const root = mkdtempSync(join(tmpdir(), 'sec-rules-'))
    try {
      mkdirSync(join(root, 'shared'), { recursive: true })
      writeFileSync(join(root, 'shared/a.ts'), "export const f = (s: string) => s.replace(/=+$/, '')\n")
      const allow = join(root, 'allow.json')
      writeFileSync(allow, '{}')
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)

      writeFileSync(allow, JSON.stringify({ 'redos-regex:shared/a.ts': 1 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(0)

      writeFileSync(allow, JSON.stringify({ 'redos-regex:shared/a.ts': 2 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
