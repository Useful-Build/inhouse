// The hash sync's logic is tested in src/shell/route-sync.test.ts against a fake address bar; this guards the wiring (the app
// has no DOM test environment): App.tsx's side of it, and that nothing writes the hash behind its back. A raw
// `history.replaceState` or `history.pushState` leaves the sync's record of what the app wrote stale, and the sync then swallows
// the next real move. The one allowed place is the browser host in src/shell/hash-bar.ts.
import { describe, expect, it } from 'vitest'
import { readApp, sourceFiles } from './source-scan.ts'


describe('App.tsx uses the one writer (a revert of its side fails here)', () => {
  const app = readApp('src/App.tsx')
  it('writes only through hashSync.sync and the hash bar, and reads each hashchange through hashBar.adopt', () => {
    expect(app).toContain('hashSync.sync({')
    expect(app).toMatch(/const apply = \(\) => \{[^}]*hashBar\.adopt\(\)/s)
  })
})

describe('no raw history writes', () => {
  it('appear in src outside the hash bar', () => {
    const raw = sourceFiles('src').filter(f => f !== 'src/shell/hash-bar.ts' && /history\.(replaceState|pushState)\(/.test(readApp(f)))
    expect(raw).toEqual([])
  })
})
