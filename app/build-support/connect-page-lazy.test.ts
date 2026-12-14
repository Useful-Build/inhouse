// The connect page is the Admins' and loads on first use: Today's first load has a size budget
// (scripts/check-bundle.mjs). Ways it could break, written first: the page imported up front (from App or anywhere else), so every
// visitor's first load carries it; the one file the entry reads for the sign-in's return importing the page's code.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const runtimeImports = (src: string) => [...src.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s+)?'([^']+)'/gm)].map(m => m[1]!)
const files = (dir: string): string[] => readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))

describe('the connect page loads on first use', () => {
  it('App.tsx imports it dynamically, and nothing else in src imports it at run time', () => {
    const app = read('src/App.tsx')
    expect(app).toMatch(/const connectChunk = chunk\(\(\) => import\('\.\/screens\/tools\/connect'\)\)/)
    expect(app).toMatch(/lazyRoute\(connectChunk,/)
    const page = /(^|\/)screens\/tools\/connect(\/index)?$|^\.\/connect$|^\.\/tools\/connect$/
    for (const file of files('src').filter(f => !f.startsWith('src/screens/tools/connect/'))) {
      expect(runtimeImports(read(file)).filter(i => page.test(i)), `${file} imports the connect page up front`).toEqual([])
    }
  })
  it('the one file of the page the entry reads (the return\'s slug) imports nothing, so it brings none of the page', () => {
    expect(runtimeImports(read('src/screens/tools/connect/pending.ts'))).toEqual([])
    const app = runtimeImports(read('src/App.tsx')).filter(i => i.includes('screens/tools/connect'))
    expect(app).toEqual(['./screens/tools/connect-return', './screens/tools/connect/pending'])
  })
})
