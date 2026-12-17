// deep.yml's check on the deep-only tests (CH-28, #968's review): it reads them from every test file's source, refuses
// any other use of a gate, pins each gate's count, lists each test with its status and fails a deep run in which any
// was skipped, missing or failed.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checkLines, EXPECTED, LINK_FILES, ROOTS, scan, scanSource, statuses } from './deep-checks.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))

const SOURCE = `
import { DEEP } from './testing/wall-clock.ts'
import {
  DEEP_SHARE_ONE,
  runs,
} from './testing/prop-runs.ts'
// a comment naming DEEP is not a use, nor /* DEEP_TIER */ this
describe('the parser', () => {
  it('a PR test', () => {})
  it.runIf(DEEP)('refusing text past the parse budget takes time linear in its length', () => {})
  test.runIf(DEEP)("a send in a chat of 2,000 events, on a fresh object and again", async () => {})
  it.runIf(DEEP)(
    'the reading of a diagram is linear: 400,000 characters of any mark take about twice the time of 200,000',
    () => {},
  )
  it.runIf(DEEP)('it\\'s escaped, see https://example.com/a', () => {})
})
describe.runIf(DEEP_SHARE_ONE)('round 4 at one seed', () => {})
`

/** A folder holding test files, each with the given source. */
function tree(sources) {
  const root = mkdtempSync(path.join(tmpdir(), 'deep-checks-'))
  for (const top of ROOTS) mkdirSync(path.join(root, top), { recursive: true })
  for (const [file, text] of Object.entries(sources)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return root
}
const one = title => `it.runIf(DEEP)('${title}', () => {})\n`
const linkSources = Object.fromEntries(LINK_FILES.map(f => [f, one(`${f} deep`)]))
const pin = n => ({ ...EXPECTED, DEEP: n })

describe('the deep-only tests check (CH-28)', () => {
  it('reads every gate\'s tests: on one line or the next, either quote, escapes undone; imports and comments aren\'t uses', () => {
    expect(scanSource(SOURCE, 'f')).toEqual([
      { gate: 'DEEP', kind: 'it', title: 'refusing text past the parse budget takes time linear in its length' },
      { gate: 'DEEP', kind: 'test', title: 'a send in a chat of 2,000 events, on a fresh object and again' },
      { gate: 'DEEP', kind: 'it', title: 'the reading of a diagram is linear: 400,000 characters of any mark take about twice the time of 200,000' },
      { gate: 'DEEP', kind: 'it', title: 'it\'s escaped, see https://example.com/a' },
      { gate: 'DEEP_SHARE_ONE', kind: 'describe', title: 'round 4 at one seed' },
    ])
  })

  it.each([
    ['a title on a variable', 'const t = "x"\nit.runIf(DEEP)(t, () => {})', /1 uses .* 0 of them/],
    ['a title built at run time', 'it.runIf(DEEP)(`at ${n}`, () => {})', /built at run time/],
    ['a gate in an if', 'if (DEEP) { it("x", () => {}) }', /lines 1\)/],
    ['skipIf', 'it.skipIf(!DEEP)("x", () => {})', /1 uses/],
    ['the old name', 'if (DEEP_TIER) test("x", () => {})', /1 uses/],
    ['a gate on a constant', 'const long = DEEP_SHARE_ONE ? 3000 : 3', /1 uses/],
    ['a gate read through a namespace import', "import * as W from './testing/wall-clock.ts'\nit.runIf(W.DEEP)('x', () => {})", /1 uses .* 0 of them/],
    ['a gate imported under another name', "import { DEEP as BIG } from './testing/wall-clock.ts'\nit.runIf(BIG)('x', () => {})", /imports a gate under another name \(DEEP as/],
    ['a gate aliased on its own line', "import {\n  runs,\n  DEEP_SHARE_ONE as ONE,\n} from './testing/prop-runs.ts'\ndescribe.runIf(ONE)('x', () => {})", /DEEP_SHARE_ONE as/],
    ['a gate between a side-effect import and the next import', "import './setup.ts'\nif (DEEP) it('x', () => {})\nimport { a } from './a.ts'", /lines 2\)/],
  ])('refuses any other use of a gate (%s), so no deep-only test hides from the list', (_what, text, message) => {
    expect(() => scanSource(text, 'f')).toThrow(message)
  })

  it('allows the named helper its uses of DEEP, by count, and no more', () => {
    const helper = "it.runIf(DEEP)('timed', () => {})\nif (DEEP) half = 1\nreturn DEEP ? 2 : 0\n"
    expect(scanSource(helper, 'server/do/brand-agent/typed-links.test.ts')).toHaveLength(1)
    expect(() => scanSource(helper + 'if (DEEP) x()\n', 'server/do/brand-agent/typed-links.test.ts')).toThrow(/4 uses/)
    expect(() => scanSource(helper, 'shared/answer-links.test.ts')).toThrow(/3 uses/)
  })

  it('scans every test file the unit run holds, and fails on a stray use anywhere there', () => {
    expect(ROOTS).toEqual(['shared', 'server', 'src', 'build-support', 'e2e/support', 'ops', 'evals', 'scripts'])
    const extra = { 'shared/answer-links-extra.test.ts': one('extra deep'), 'server/x/y.test.ts': one('server deep'), 'ops/o.test.ts': one('ops deep'), 'e2e/support/s.test.ts': one('support deep'), 'scripts/z.test.mjs': one('script deep'), 'e2e/real/r.test.ts': one('not scanned') }
    const tests = scan(tree({ ...linkSources, ...extra }), 'DEEP', pin(LINK_FILES.length + 5))
    expect(tests.map(t => t.file)).toEqual(expect.arrayContaining(['server/x/y.test.ts', 'ops/o.test.ts', 'e2e/support/s.test.ts', 'scripts/z.test.mjs']))
    expect(tests.some(t => t.file.startsWith('e2e/real/'))).toBe(false)
    for (const file of ['build-support/b.test.ts', 'evals/e.test.ts']) {
      expect(() => scan(tree({ ...linkSources, [file]: 'if (DEEP) {}\n' }), 'DEEP', pin(LINK_FILES.length))).toThrow(`${file}: 1 uses`)
    }
    // This check's own tests hold gate names as sample text; they're the one file left out.
    expect(scan(tree({ ...linkSources, 'scripts/deep-checks.test.mjs': 'if (DEEP) {}\n' }), 'DEEP', pin(LINK_FILES.length))).toHaveLength(LINK_FILES.length)
  })

  it('fails when a gate\'s count isn\'t the pinned one, a link file holds none, or one file has a title twice', () => {
    const root = tree(linkSources)
    expect(scan(root, 'DEEP', pin(LINK_FILES.length))).toHaveLength(LINK_FILES.length)
    expect(() => scan(root, 'DEEP', pin(LINK_FILES.length + 1))).toThrow(/5 DEEP tests, 6 expected/)
    const without = tree({ ...linkSources, [LINK_FILES[3]]: 'it("a PR test", () => {})\n', 'shared/other.test.ts': one('moved') })
    expect(() => scan(without, 'DEEP', pin(LINK_FILES.length))).toThrow(new RegExp(`no runIf\\(DEEP\\) test in ${LINK_FILES[3]}`))
    const twice = tree({ ...linkSources, [LINK_FILES[0]]: one('same') + one('same') })
    expect(() => scan(twice, 'DEEP', pin(LINK_FILES.length + 1))).toThrow(/two DEEP tests with one title/)
    expect(() => scan(root, 'NIGHTLY')).toThrow(/no gate/)
  })

  it('lists each test as passed, failed, skipped or missing (a describe by the tests under it); only all passed is ok', () => {
    const tests = [
      { kind: 'it', file: 'a.test.ts', title: 'ran' },
      { kind: 'it', file: 'a.test.ts', title: 'broke' },
      { kind: 'it', file: 'b.test.ts', title: 'skipped' },
      { kind: 'it', file: 'b.test.ts', title: 'gone' },
      { kind: 'describe', file: 'c.test.ts', title: 'round 4' },
      { kind: 'describe', file: 'c.test.ts', title: 'empty' },
    ]
    const inventory = {
      tests: [
        { project: 'node', file: 'a.test.ts', title: 'outer > ran', status: 'passed' },
        { project: 'node', file: 'a.test.ts', title: 'broke', status: 'failed' },
        { project: 'node', file: 'b.test.ts', title: 'outer > skipped', status: 'skipped' },
        { project: 'node', file: 'b.test.ts', title: 'outer > gone too', status: 'passed' },
        { project: 'node', file: 'c.test.ts', title: 'round 4 > no fragment leaves an address', status: 'passed' },
      ],
    }
    const rows = statuses(tests, inventory)
    expect(rows.map(r => r.status)).toEqual(['passed', 'failed', 'skipped', 'missing', 'passed', 'missing'])
    const { ok, lines } = checkLines(rows)
    expect(ok).toBe(false)
    expect(lines[0]).toBe('### Deep-only tests (DEEP): 4 of 6 not passed')
    expect(lines).toContain('| `b.test.ts` | skipped | **skipped** |')
    expect(lines).toContain('| `a.test.ts` | ran | executed, passed |')
    expect(checkLines(statuses([tests[0], tests[4]], inventory)).ok).toBe(true)
    expect(checkLines([]).ok).toBe(false)
  })

  it('the real tree: no stray gate in any test file, and share 1\'s deep-only tests are the CH-32 rerun and the scrub sweep', () => {
    expect(scan(APP, 'DEEP_SHARE_ONE')).toEqual([
      { gate: 'DEEP_SHARE_ONE', kind: 'describe', file: 'server/trace/scrub.differential.test.ts', title: 'glued texts at seeds 1 to 200,000 against the baseline' },
      { gate: 'DEEP_SHARE_ONE', kind: 'describe', file: 'server/trace/scrub.differential.test.ts', title: 'glued texts in a seed window that moves each night against the baseline' },
      { gate: 'DEEP_SHARE_ONE', kind: 'describe', file: 'src/screens/chat/answer-links.render.test.ts', title: 'round 4 at the seed that failed on main, -203137931' },
    ])
  })

  // The real tree's deep-only timed tests (#957's), so a test added, deleted or moved off its gate fails a PR's unit
  // run, not only the nightly. Pinned by hand, like EXPECTED: move both with the tests.
  it('the real tree: the deep-only timed tests, by file', () => {
    const tests = scan(APP, 'DEEP')
    expect(tests).toHaveLength(20)
    const byFile = {}
    for (const t of tests) byFile[t.file] = (byFile[t.file] ?? 0) + 1
    expect(byFile).toEqual({
      'evals/anytool/encodings.test.ts': 1,
      'evals/exfiltration/leak-check-timing.test.ts': 2,
      'evals/read-side/redos.test.ts': 1,
      'server/do/brand-agent/map-events.test.ts': 1,
      'server/do/brand-agent/typed-links.test.ts': 1,
      'server/trace/scrub.differential.test.ts': 1,
      'server/trace/scrub.test.ts': 1,
      'shared/answer-links.test.ts': 6,
      'shared/typed-links-drawn.test.ts': 2,
      'shared/typed-links-text.test.ts': 1,
      'src/diagram-frame/style-addresses.test.ts': 1,
      'src/screens/chat/answer-links.render.test.ts': 1,
      'src/screens/tools/tool-text.property.test.ts': 1,
    })
    expect(tests.map(t => t.title)).toContain('rows of blanks in a diagram are read once (the comment-line pattern doesn\'t read on from every row)')
  })
})
