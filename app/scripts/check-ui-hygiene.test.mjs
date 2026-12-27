// Probes for scripts/check-ui-hygiene.mjs: reproduces real UI, CSS, focus, storage, TDZ, constructor-import,
// and server-timezone defects and verifies the checker fails on broken code and passes on fixed code.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkFile, checkIndexCss } from './check-ui-hygiene.mjs'

const script = fileURLToPath(new URL('./check-ui-hygiene.mjs', import.meta.url))

describe('check-ui-hygiene rules', () => {
  test('tailwind-source-none catches bare @import "tailwindcss"; and passes with source(none)', () => {
    expect(checkIndexCss('@import "tailwindcss";\n').map(h => h.rule)).toEqual(['tailwind-source-none'])
    expect(checkIndexCss('@import "tailwindcss" source(none);\n@source "./";\n')).toEqual([])
  })

  test('bare-outline-none catches outline-none without focus-visible and allows paired focus-visible ring', () => {
    const broken = 'export const A = () => <h3 tabIndex={-1} className="outline-none">Card</h3>\n'
    expect(checkFile('src/screens/chat/AskCard.tsx', broken).map(h => h.rule)).toEqual(['bare-outline-none'])

    const fixed = 'export const A = () => <h3 tabIndex={-1} className="outline-none focus-visible:ring-2">Card</h3>\n'
    expect(checkFile('src/screens/chat/AskCard.tsx', fixed)).toEqual([])
  })

  test('raw-z-index catches z-40/z-50 outside components/ui and allows --app-z-* token classes', () => {
    const broken = 'export const A = () => <div className="fixed inset-0 z-50" />\n'
    expect(checkFile('src/screens/Dialog.tsx', broken).map(h => h.rule)).toEqual(['raw-z-index'])
    expect(checkFile('src/components/ui/sheet.tsx', broken)).toEqual([])

    const fixed = 'export const A = () => <div className="fixed inset-0 z-sheet" />\n'
    expect(checkFile('src/screens/Dialog.tsx', fixed)).toEqual([])
  })

  test('unmanaged-storage catches direct localStorage and sessionStorage reads/writes', () => {
    const broken = "export const read = () => localStorage.getItem('k') ?? sessionStorage.getItem('k')\n"
    expect(checkFile('src/screens/A.tsx', broken).map(h => h.rule)).toEqual([
      'unmanaged-storage',
      'unmanaged-storage',
    ])
  })

  test('store-getstate-in-create catches synchronous self.getState() inside create() and allows it in action callbacks', () => {
    const broken = `
      const useUi = create((set) => {
        const cur = useUi.getState()
        return { n: cur.n, inc: () => set({ n: 1 }) }
      })
      export { useUi }
    `
    expect(checkFile('src/state/store.ts', broken).map(h => h.rule)).toEqual(['store-getstate-in-create'])

    const fixed = `
      const useUi = create((set) => ({
        n: 0,
        inc: () => { const cur = useUi.getState(); set({ n: cur.n + 1 }) },
      }))
      export { useUi }
    `
    expect(checkFile('src/state/store.ts', fixed)).toEqual([])
  })

  test('unawaited-import-in-constructor catches dynamic import() inside a class constructor', () => {
    const broken = `
      export class MockAgent {
        constructor() { void import('./data') }
      }
    `
    expect(checkFile('src/agent/mock.ts', broken).map(h => h.rule)).toEqual(['unawaited-import-in-constructor'])

    const fixed = `
      export class MockAgent {
        async preload() { await import('./data') }
      }
    `
    expect(checkFile('src/agent/mock.ts', fixed)).toEqual([])
  })

  test('server-intl-missing-timezone catches Intl.DateTimeFormat without timeZone in server/', () => {
    const broken = "export const fmt = () => new Intl.DateTimeFormat('en-US', { hour: 'numeric' })\n"
    expect(checkFile('server/routines/slots.ts', broken).map(h => h.rule)).toEqual(['server-intl-missing-timezone'])

    const fixed = "export const fmt = (tz: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', timeZone: tz })\n"
    expect(checkFile('server/routines/slots.ts', fixed)).toEqual([])
  })

  test('CLI fails when allowlist is exceeded or stale and passes when exact', () => {
    const root = mkdtempSync(join(tmpdir(), 'ui-hygiene-'))
    try {
      mkdirSync(join(root, 'src'), { recursive: true })
      writeFileSync(join(root, 'src/index.css'), '@import "tailwindcss" source(none);\n')
      writeFileSync(join(root, 'src/a.tsx'), 'export const A = () => <div className="z-20" />\n')
      const allow = join(root, 'allow.json')
      writeFileSync(allow, '{}')
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)

      writeFileSync(allow, JSON.stringify({ 'raw-z-index:src/a.tsx': 1 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(0)

      writeFileSync(allow, JSON.stringify({ 'raw-z-index:src/a.tsx': 2 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
