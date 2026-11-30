// Credit (connect plan checklist 11; M4 ground rule "Credit"): a hub module that carries over Executor's list or rule closely
// names Executor and its commit, and keeps the copyright line and the MIT notice. M4-J's check, kept as a test so a later edit
// that drops a header, or a new module that cites the commit with no notice, fails here:
//  1. the four modules known to carry something over still name the commit and the copyright line, and each holds the
//     notice's text itself or says which file does;
//  2. no other hub source names Executor or the commit (a new carried-over module has to join the list above, with its notice);
//  3. docs/adopted-libraries.md names Executor, the commit it was read at, its licence and the layer it informed.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const COMMIT = 'd30f09c'
const COPYRIGHT = 'Copyright (c) 2026 Rhys Sullivan'
const NOTICE_TEXT = 'Permission is hereby granted, free of charge'
const HUB = fileURLToPath(new URL('..', import.meta.url).href)
const REPO = fileURLToPath(new URL('../../..', import.meta.url).href)

/** Carried over, and where the notice's full text lives: `exceptions.ts`, `reasons.ts` and `microsoft.ts` hold it; `normalise.ts` points at `exceptions.ts`. */
const CARRIED = {
  'oauth/exceptions.ts': 'full',
  'connections/reasons.ts': 'full',
  'oauth/providers/microsoft.ts': 'full',
  'oauth/normalise.ts': 'exceptions.ts',
} as const

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  if (e.name === 'node_modules') return []
  const p = join(dir, e.name)
  return e.isDirectory() ? sources(p) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts') ? [p] : []
})
const text = (path: string) => readFileSync(path, 'utf8')

describe('credit to Executor (checklist 11)', () => {
  it('the four modules that carry something over name the commit, the copyright and the licence', () => {
    for (const [file, notice] of Object.entries(CARRIED)) {
      const t = text(join(HUB, file))
      expect(t, `${file} names the commit`).toContain(COMMIT)
      expect(t, `${file} names Executor`).toContain('Executor')
      expect(t, `${file} names the licence`).toContain('MIT License')
      expect(t, `${file} keeps the copyright line`).toContain(COPYRIGHT)
      expect(t, `${file} holds the notice or says where it is`).toContain(notice === 'full' ? NOTICE_TEXT : notice)
    }
  })

  it('no other hub source names Executor or its commit: the credited set is exactly the four', () => {
    const naming = sources(HUB).filter(f => text(f).includes(COMMIT) || text(f).includes('Executor')).map(f => relative(HUB, f)).sort()
    expect(naming).toEqual(Object.keys(CARRIED).sort())
  })

  it('the adopted-libraries record names Executor, the commit, its licence and the layer', () => {
    const row = text(join(REPO, 'docs/adopted-libraries.md')).split('\n').find(l => l.startsWith('**Executor**'))
    expect(row, 'a row for Executor').toBeDefined()
    expect(row).toContain('MIT')
    expect(row).toContain(COMMIT)
    expect(row).toContain('app/hub/oauth/')
    expect(row).toContain('not a dependency')
  })
})
