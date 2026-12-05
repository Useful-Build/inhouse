// S-02b round 3: every class in a drawn diagram gets tidySvg's prefix (src/screens/chat/markdown/diagram-svg.ts
// FIGURE_CLASS_PREFIX), so no class rule of the app's can apply to a figure. That holds only while no source of the app's
// (a component's classes, a stylesheet) names a class with that prefix: Tailwind and index.css then make no rule for one.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SRC = new URL('../src/', import.meta.url)
const SVG = 'screens/chat/markdown/diagram-svg.ts'
const files = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? files(new URL(`${e.name}/`, dir)) : /\.(tsx?|css)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [new URL(e.name, dir)] : [])

describe("the figure's class prefix", () => {
  it("no source of the app's names it, but tidySvg", () => {
    const prefix = /FIGURE_CLASS_PREFIX = '([^']+)'/.exec(readFileSync(new URL(SVG, SRC), 'utf8'))?.[1]
    expect(prefix).toBe('ih-fig-')
    const naming = files(SRC).filter(f => readFileSync(f, 'utf8').includes(prefix!)).map(f => f.pathname.slice(SRC.pathname.length))
    expect(naming).toEqual([SVG])
  })
})
