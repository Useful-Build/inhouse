// A lazy module is loaded in its own statement (`const m = await import('./x')`), never as `import('./x').then(m => call(m))`. Vite compiles a
// dynamic import into `__vitePreload(() => import('./x').then(...), deps)`: the helper wraps the WHOLE chain, so any rejection of the call
// (an API refusal, a 400 with its reason) is taken for a failed preload, fires `vite:preloadError`, and App.tsx's handler reloads the page
// (once per 30 s). Found on the connect screens' E2E run (M4-U1): a refused address reloaded the page. Ways it could break, written first:
// a client method that chains a call onto its import, so one refusal loses the page the person is on.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../src/agent/http/client.ts', import.meta.url), 'utf8')

describe('the HTTP client loads its lazy modules in a statement of their own', () => {
  it('no `import(...).then(` chains a call onto the import (the one allowed: files.ts\'s refusal wording, which cannot reject)', () => {
    const chained = src.split('\n').map((l, i) => [i + 1, l] as const).filter(([, l]) => /\bimport\(\s*['"][^'"]+['"]\s*\)\s*\.then\(/.test(l) && !l.includes('uploadRefusalText'))
    expect(chained.map(([n, l]) => `${n}: ${l.trim().slice(0, 100)}`)).toEqual([])
  })
  it('the check sees a chained import (control)', () => {
    expect(/\bimport\(\s*['"][^'"]+['"]\s*\)\s*\.then\(/.test("detect: url => import('./connections').then(m => this.plain(() => m.detectAddress(this.http, url))),")).toBe(true)
    expect(/\bimport\(\s*['"][^'"]+['"]\s*\)\s*\.then\(/.test("detect: async url => { const m = await import('./connections'); return this.plain(() => m.x()) },")).toBe(false)
  })
})
