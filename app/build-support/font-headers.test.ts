// The fonts have no hash in their names, so public/_headers is the only thing that says how long a browser may keep one.
// Ways it could break: a font is revalidated on every load again (each page load waits on a conditional request per font),
// or it is marked immutable (a changed font never reaches a returning visitor, because the name stays the same).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const lines = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').split('\n')

/** The `Cache-Control` value of the `/fonts/*` block. */
const fontsCacheControl = (): string => {
  const start = lines.indexOf('/fonts/*')
  expect(start).toBeGreaterThan(-1)
  const line = lines.slice(start + 1).find(l => /^\s+Cache-Control:/.test(l))
  expect(line).toBeDefined()
  return line!.trim().replace(/^Cache-Control:\s*/, '')
}

describe('the fonts headers', () => {
  it('keep a font for a week and re-check it in the background, never immutable', () => {
    const value = fontsCacheControl()
    expect(value).toMatch(/\bmax-age=604800\b/)
    expect(value).toMatch(/\bstale-while-revalidate=\d+\b/)
    expect(value).not.toMatch(/immutable|must-revalidate|no-cache|no-store/)
  })
})
