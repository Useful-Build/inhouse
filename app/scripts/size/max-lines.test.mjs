// The `max-lines` lint rule (error at 800) has an `off` override that grandfathers the files already over 800 lines.
// The list may only shrink: an entry whose file is gone, renamed or now at 800 lines or fewer fails here, so a split
// can't leave a stale entry that quietly exempts a future file of the same name.
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const APP = new URL('../../', import.meta.url)
const LIMIT = 800
const config = JSON.parse(readFileSync(new URL('.oxlintrc.json', APP), 'utf8'))
const lines = path => {
  const text = readFileSync(new URL(path, APP), 'utf8')
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
}
const offList = config.overrides.filter(o => o.rules?.['max-lines'] === 'off').flatMap(o => o.files)

describe('the max-lines grandfather list', () => {
  test('the rule is an error at 800 and the list is not empty', () => {
    expect(config.rules['max-lines']).toEqual(['error', { max: LIMIT }])
    expect(offList.length).toBeGreaterThan(0)
  })
  test.each(offList)('%s exists and is still over 800 lines (drop the entry once it is split)', path => {
    expect(existsSync(new URL(path, APP)), 'the file is gone or renamed: remove the entry').toBe(true)
    expect(lines(path)).toBeGreaterThan(LIMIT)
  })
})
