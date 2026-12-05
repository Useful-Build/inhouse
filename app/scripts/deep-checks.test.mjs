// deep.yml's check on the deep-only timed tests (CH-28): it reads them from the source, lists each with its status and
// fails a deep run in which any was skipped, missing or failed.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkLines, LINK_FILES, scan, scanSource, statuses } from './deep-checks.mjs'

const SOURCE = `
import { DEEP } from './testing/wall-clock.ts'
describe('the parser', () => {
  it('a PR test', () => {})
  it.runIf(DEEP)('refusing text past the parse budget takes time linear in its length', () => {})
  test.runIf(DEEP)("a send in a chat of 2,000 events, on a fresh object and again", async () => {})
  it.runIf(DEEP)(
    'the reading of a diagram is linear: 400,000 characters of any mark take about twice the time of 200,000',
    () => {},
  )
  it.runIf(DEEP)('it\\'s escaped', () => {})
})
`

/** A folder holding the link files, each with the given source. */
function tree(sources) {
  const root = mkdtempSync(path.join(tmpdir(), 'deep-checks-'))
  for (const [file, text] of Object.entries(sources)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return root
}
const one = title => `it.runIf(DEEP)('${title}', () => {})\n`

describe('the deep-only timed tests check (CH-28)', () => {
  it('reads every runIf(DEEP) title, on one line or the next, either quote, escapes undone', () => {
    expect(scanSource(SOURCE, 'f')).toEqual([
      'refusing text past the parse budget takes time linear in its length',
      'a send in a chat of 2,000 events, on a fresh object and again',
      'the reading of a diagram is linear: 400,000 characters of any mark take about twice the time of 200,000',
      'it\'s escaped',
    ])
  })

  it('refuses a runIf(DEEP) whose title it can\'t read, so none goes unchecked', () => {
    expect(() => scanSource('const t = "x"\nit.runIf(DEEP)(t, () => {})', 'f')).toThrow(/1 runIf\(DEEP\) calls, 0/)
    expect(() => scanSource('it.runIf(DEEP)(`at ${n}`, () => {})', 'f')).toThrow(/built at run time/)
  })

  it('scans the link files\' families and fails when a link file holds none', () => {
    const sources = Object.fromEntries(LINK_FILES.map(f => [f, one(`${f} deep`)]))
    const root = tree({ ...sources, 'shared/answer-links-extra.test.ts': one('extra deep'), 'shared/other.test.ts': one('not scanned') })
    const tests = scan(root)
    expect(tests).toHaveLength(LINK_FILES.length + 1)
    expect(tests).toContainEqual({ file: 'shared/answer-links-extra.test.ts', title: 'extra deep' })
    expect(tests.some(t => t.file === 'shared/other.test.ts')).toBe(false)
    const without = tree({ ...sources, [LINK_FILES[3]]: 'it("a PR test", () => {})\n' })
    expect(() => scan(without)).toThrow(new RegExp(`no runIf\\(DEEP\\) test in ${LINK_FILES[3]}`))
  })

  it('lists each test as passed, failed, skipped or missing, and only an all-passed run is ok', () => {
    const tests = [
      { file: 'a.test.ts', title: 'ran' },
      { file: 'a.test.ts', title: 'broke' },
      { file: 'b.test.ts', title: 'skipped' },
      { file: 'b.test.ts', title: 'gone' },
    ]
    const inventory = {
      tests: [
        { project: 'node', file: 'a.test.ts', title: 'outer > ran', status: 'passed' },
        { project: 'node', file: 'a.test.ts', title: 'broke', status: 'failed' },
        { project: 'node', file: 'b.test.ts', title: 'outer > skipped', status: 'skipped' },
        { project: 'node', file: 'b.test.ts', title: 'outer > gone too', status: 'passed' },
      ],
    }
    const rows = statuses(tests, inventory)
    expect(rows.map(r => r.status)).toEqual(['passed', 'failed', 'skipped', 'missing'])
    const { ok, lines } = checkLines(rows)
    expect(ok).toBe(false)
    expect(lines[0]).toBe('### Deep-only timed tests: 3 of 4 not passed')
    expect(lines).toContain('| `b.test.ts` | skipped | **skipped** |')
    expect(lines).toContain('| `a.test.ts` | ran | executed, passed |')
    expect(checkLines(statuses([tests[0]], inventory)).ok).toBe(true)
    expect(checkLines([]).ok).toBe(false)
  })
})
