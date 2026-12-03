// Words the app may never say on its own (U-01, U-16): a status no event sent, and sentences that state facts nobody
// checked. Scanned in the shipped code and its fixtures (tests are left out: they assert these are gone).
//  1. "Reading your question" anywhere in src/, server/ or shared/ (W6: the status line's words come from the run).
//  2. Unchecked facts in src/shell and src/state (U-16): "this morning", "changed nothing", "about two minutes".
//  3. A refusal that blames a team setting for a product rule (U-20): "your team doesn't allow", "raise the limit in Settings".
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))
const SHIPPED = /\.(ts|tsx|json)$/
const isTest = (f: string) => /\.test\.|[/\\]testing[/\\].*\.test\.|\.spec\./.test(f)

function files(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'node_modules') out.push(...files(p)) } else if (SHIPPED.test(name) && !isTest(p)) out.push(p)
  }
  return out
}
const hits = (roots: string[], re: RegExp) => roots.flatMap(r => files(join(APP, r))).filter(f => re.test(readFileSync(f, 'utf8'))).map(f => relative(APP, f))

describe('words the app never makes up', () => {
  it('no "Reading your question" placeholder in the app, the server, the shared code or the fixtures (W6)', () => {
    expect(hits(['src', 'server', 'shared'], /Reading your question/)).toEqual([])
  })
  it('no refusal blames a team setting for a product rule (U-20, W10)', () => {
    expect(hits(['src', 'shared'], /your team doesn't allow|raise the limit in Settings/)).toEqual([])
  })
  it('no unchecked facts in the shell and the state (U-16)', () => {
    expect(hits(['src/shell', 'src/state'], /this morning|changed nothing|about two minutes/i)).toEqual([])
  })
})
