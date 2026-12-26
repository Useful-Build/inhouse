// Today's first load is held to a gzip budget (scripts/check-bundle.mjs) and Streamdown with its parsers is about 170 KB of
// it, so the renderer must stay its own chunk. Ways it comes back into the entry, written first: a screen or a component
// imports renderer.tsx (or streamdown, remark-breaks) at run time instead of going through the lazy index.tsx; or index.tsx
// itself imports it up front. Mermaid is larger still and isn't in the app's bundle at all: it runs only in the
// sandboxed diagram frame, whose page build-support/diagram-frame.ts bundles from src/diagram-frame/main.ts, the one file
// that imports it. Type imports are erased by the build and are fine.
import { describe, expect, it } from 'vitest'
import { readApp, runtimeImports, sourceFiles } from './source-scan.ts'

const DIR = 'src/screens/chat/markdown/'
/** What loads only with the renderer: Streamdown, remark-breaks, and the renderer's own files (as another file names them). */
const HEAVY_OUTSIDE = /markdown\/(renderer|components|plugins|diagram|diagram-engine|diagram-svg|diagram-theme|diagram-frame)$|^streamdown$|^remark-breaks$|^mermaid$|^@streamdown\/mermaid$/
const HEAVY_INSIDE = /^\.\/(renderer|components|plugins)$|^streamdown$|^remark-breaks$|^mermaid$|^@streamdown\/mermaid$/

describe('the markdown renderer is a chunk of its own', () => {
  it('only renderer.tsx imports the renderer, Streamdown and the files only it uses, at run time', () => {
    for (const path of sourceFiles('src')) {
      // The renderer, and the diagram frame's own script (built into the frame's page, never the app).
      if (path === `${DIR}renderer.tsx` || path === 'src/diagram-frame/main.ts') continue
      for (const i of runtimeImports(readApp(path))) expect((path.startsWith(DIR) ? HEAVY_INSIDE : HEAVY_OUTSIDE).test(i), `${path} imports ${i} up front`).toBe(false)
    }
  })

  it("no app file imports mermaid, up front or with import(): only the diagram frame's own script does (S-02b)", () => {
    const frame = 'src/diagram-frame/main.ts'
    expect(runtimeImports(readApp(frame))).toContain('mermaid')
    for (const path of sourceFiles('src')) {
      if (path === frame) continue
      const src = readApp(path)
      expect(runtimeImports(src).filter(i => /^(@streamdown\/)?mermaid$/.test(i)), `${path} imports mermaid up front`).toEqual([])
      expect(src, `${path} loads mermaid with import()`).not.toMatch(/import\(\s*['"](@streamdown\/)?mermaid['"]\s*\)/)
    }
  })

  it("nothing in the app imports the frame's own script: it is built into the frame's page, never into the app", () => {
    for (const path of sourceFiles('src')) {
      expect(runtimeImports(readApp(path)).filter(i => /diagram-frame\/main/.test(i)), path).toEqual([])
    }
  })

  it('index.tsx loads it with a dynamic import', () => {
    const index = readApp(`${DIR}index.tsx`)
    expect(index).toMatch(/import\('\.\/renderer'\)/)
  })
})
