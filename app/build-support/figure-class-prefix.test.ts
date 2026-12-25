// Every class in a drawn diagram gets tidySvg's prefix (src/screens/chat/markdown/diagram-svg.ts
// FIGURE_CLASS_PREFIX), so no class rule of the app's can apply to a figure. That holds only while no source of the app's
// (a component's classes, a stylesheet) names a class with that prefix: Tailwind and index.css then make no rule for one.
import { describe, expect, it } from 'vitest'
import { readApp, sourceFiles } from './source-scan.ts'

const SVG = 'src/screens/chat/markdown/diagram-svg.ts'

describe("the figure's class prefix", () => {
  it("no source of the app's names it, but tidySvg", () => {
    const prefix = /FIGURE_CLASS_PREFIX = '([^']+)'/.exec(readApp(SVG))?.[1]
    expect(prefix).toBe('ih-fig-')
    const naming = sourceFiles('src', /\.(tsx?|css)$/).filter(f => readApp(f).includes(prefix!))
    expect(naming).toEqual([SVG])
  })
})
