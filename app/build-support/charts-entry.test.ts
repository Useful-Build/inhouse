// The chart drawings (src/charts/) carry Motion and d3, so they load as their own chunk when an answer has a chart, never
// with Today's first load (scripts/check-bundle.mjs holds its budget). Ways they come back into the entry, written first:
// a screen, the chat or the composer imports a file from src/charts/ at run time instead of with `import()`; or a file
// outside it imports Motion or d3 itself. Type imports are erased by the build and are fine.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SRC = new URL('../src/', import.meta.url)
const files = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? files(new URL(`${e.name}/`, dir)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [new URL(e.name, dir)] : []))
/** The modules a file imports at run time (`import type` is erased by the build). A dynamic `import()` is not one. */
const runtimeImports = (src: string) => [...src.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s+)?'([^']+)'/gm)].map(m => m[1])
const CHARTS = /(^|\/)charts(\/|$)/
const HEAVY = /^(motion|framer-motion)(\/|$)|^d3-/

describe('the charts are a chunk of their own', () => {
  it('no file outside src/charts/ imports it, Motion or d3 up front', () => {
    for (const file of files(SRC)) {
      const path = file.pathname.slice(SRC.pathname.length)
      if (path.startsWith('charts/')) continue
      for (const i of runtimeImports(readFileSync(file, 'utf8'))) {
        expect(CHARTS.test(i) || HEAVY.test(i), `${path} imports ${i} up front`).toBe(false)
      }
    }
  })

  it("the renderer loads the chart card and the chart block reader only with a chart, never up front", () => {
    // components.tsx and plugins.ts are in the renderer the chat prefetches: they may know the fence words
    // (shared/chart-fence.ts), but the card (markdown/chart.tsx) and the reader (shared/chart-block.ts) load with
    // `import()` from chart-frame.tsx.
    for (const path of ['screens/chat/markdown/components.tsx', 'screens/chat/markdown/plugins.ts', 'screens/chat/markdown/chart-frame.tsx', 'screens/chat/markdown/chart-text.ts']) {
      for (const i of runtimeImports(readFileSync(new URL(path, SRC), 'utf8'))) {
        expect(/\/chart$|chart-block/.test(i), `${path} imports ${i} up front`).toBe(false)
      }
    }
  })

  it('the probe catches an up-front import and lets a lazy one and a type through', () => {
    const imports = runtimeImports("import Chart from '../../charts'\nimport { m } from 'motion/react'\nimport type { ChartModel } from '../charts/model'\nconst C = lazy(() => import('../charts'))\n")
    expect(imports).toEqual(['../../charts', 'motion/react'])
    expect(imports.every(i => CHARTS.test(i) || HEAVY.test(i))).toBe(true)
  })
})
