// Probes for the promoted oxlint correctness, React, accessibility, and base-UI wrapper rules in .oxlintrc.json.
// Each case reproduces a real past bug class in a scratch directory alongside the real config and confirms oxlint
// fails on the broken code and passes on the fixed version.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const app = fileURLToPath(new URL('..', import.meta.url))
const oxlint = join(app, 'node_modules', '.bin', 'oxlint')

function lint(files, roots = ['src', 'shared']) {
  const root = mkdtempSync(join(tmpdir(), 'oxlint-rules-'))
  try {
    const config = JSON.parse(readFileSync(join(app, '.oxlintrc.json'), 'utf8'))
    delete config.$schema
    writeFileSync(join(root, '.oxlintrc.json'), JSON.stringify(config))
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(root, rel, '..'), { recursive: true })
      writeFileSync(join(root, rel), text)
    }
    const existingRoots = roots.filter(r => Object.keys(files).some(k => k.startsWith(`${r}/`)))
    const r = spawnSync(oxlint, ['-c', '.oxlintrc.json', '--format', 'unix', ...existingRoots], { cwd: root, encoding: 'utf8' })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('strict oxlint guardrails', () => {
  test('fails on missing useEffect dependency and passes when dependencies are complete', () => {
    const bad = lint({
      'src/a.tsx': "import { useEffect } from 'react'\nexport function A({ id }: { id: string }) { useEffect(() => { console.log(id) }, []); return null }\n",
    })
    expect(bad.status).toBe(1)
    expect(bad.out).toContain('exhaustive-deps')

    const good = lint({
      'src/a.tsx': "import { useEffect } from 'react'\nexport function A({ id }: { id: string }) { useEffect(() => { console.log(id) }, [id]); return null }\n",
    })
    expect(good.status).toBe(0)
  })

  test('fails on impure Date.now() during render and passes when anchored in state', () => {
    const bad = lint({
      'src/a.tsx': 'export function A() { return <span>{Date.now()}</span> }\n',
    })
    expect(bad.status).toBe(1)
    expect(bad.out).toContain('react(purity)')

    const good = lint({
      'src/a.tsx': "import { useState } from 'react'\nexport function A() { const [t] = useState(() => Date.now()); return <span>{t}</span> }\n",
    })
    expect(good.status).toBe(0)
  })

  test('fails on unsafe optional chaining and non-null asserted optional chain', () => {
    const bad = lint({
      'shared/a.ts': 'export const f = (x?: { a?: { b: number } }) => (x?.a as { b: number }).b\n',
      'shared/b.ts': 'export const g = (x?: { a?: string }) => x?.a!\n',
    })
    expect(bad.status).toBe(1)
    expect(bad.out).toContain('no-unsafe-optional-chaining')
    expect(bad.out).toContain('no-non-null-asserted-optional-chain')
  })

  test('fails on confusing non-null assertion beside equality or in operator', () => {
    const bad = lint({
      'shared/a.ts': 'export const f = (a?: number, b?: number) => a! === b\n',
    })
    expect(bad.status).toBe(1)
    expect(bad.out).toContain('no-confusing-non-null-assertion')

    const good = lint({
      'shared/a.ts': 'export const f = (a?: number, b?: number) => { const x = a!; return x === b }\n',
    })
    expect(good.status).toBe(0)
  })

  test('fails on invalid ARIA role and passes on valid ARIA role', () => {
    const bad = lint({
      'src/a.tsx': 'export function A() { return <div role="not-a-role">hi</div> }\n',
    })
    expect(bad.status).toBe(1)
    expect(bad.out).toContain('aria-role')

    const good = lint({
      'src/a.tsx': 'export function A() { return <div role="status">hi</div> }\n',
    })
    expect(good.status).toBe(0)
  })

  test('fails when screens import base tooltip or sheet directly, allows src/ui wrappers and TooltipProvider', () => {
    const bad = lint({
      'src/screens/a.tsx': "import { Tooltip } from '@/components/ui/tooltip'\nexport const A = Tooltip\n",
      'src/screens/b.tsx': "import { SheetContent } from '@/components/ui/sheet'\nexport const B = SheetContent\n",
    })
    expect(bad.status).toBe(1)
    expect(bad.out).toContain('src/screens/a.tsx')
    expect(bad.out).toContain('src/screens/b.tsx')

    const good = lint({
      'src/main.tsx': "import { TooltipProvider } from '@/components/ui/tooltip'\nexport const M = TooltipProvider\n",
      'src/ui/tooltip.tsx': "import { Tooltip } from '@/components/ui/tooltip'\nexport const T = Tooltip\n",
      'src/ui/sheet.tsx': "import { SheetContent } from '@/components/ui/sheet'\nexport const S = SheetContent\n",
      'src/screens/ok.tsx': "import { Tooltip } from '../ui/tooltip'\nexport const Ok = Tooltip\n",
    })
    expect(good.status).toBe(0)
  })
})
