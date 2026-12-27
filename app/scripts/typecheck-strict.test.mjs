// Probes for strict TypeScript indexed-access checking across hub, worker/shared, and runner projects.
// Confirms noUncheckedIndexedAccess stays enabled and rejects unchecked array/record dereferences that caused
// production TypeError crashes when arrays were empty or record keys were absent.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const app = fileURLToPath(new URL('..', import.meta.url))
const tsc = join(app, 'node_modules/typescript/bin/tsc')

const readJsonc = rel => {
  const raw = readFileSync(join(app, rel), 'utf8')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/,(\s*[}\]])/g, '$1')
  return JSON.parse(raw)
}

describe('noUncheckedIndexedAccess compiler guardrail', () => {
  for (const rel of ['hub/tsconfig.json', 'tsconfig.worker.json', 'runner/tsconfig.json']) {
    test(`${rel} enables noUncheckedIndexedAccess`, () => {
      expect(readJsonc(rel).compilerOptions?.noUncheckedIndexedAccess).toBe(true)
    })
  }

  test('tsc with noUncheckedIndexedAccess rejects unchecked array[0].prop and record[key].prop and accepts guarded code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tsc-indexed-'))
    try {
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, noUncheckedIndexedAccess: true, noEmit: true, target: 'es2023', module: 'esnext' },
        include: ['probe.ts'],
      }))
      writeFileSync(join(dir, 'probe.ts'), `
        export function firstId(modes: { id: string }[]): string { return modes[0].id }
        export function sinceOf(details: Record<string, { since: string }>, id: string): string { return details[id].since }
      `)
      const bad = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' })
      expect(bad.status).not.toBe(0)
      expect(`${bad.stdout}${bad.stderr}`).toContain('possibly \'undefined\'')

      writeFileSync(join(dir, 'probe.ts'), `
        export function firstId(modes: { id: string }[]): string | null { return modes[0]?.id ?? null }
        export function sinceOf(details: Record<string, { since: string }>, id: string): string | null { return details[id]?.since ?? null }
      `)
      const good = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' })
      expect(good.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
