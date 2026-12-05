// Tests for the size tools: what counts (classify.mjs), the diff reader (numstat.mjs), the PR size gate (pr-size.mjs) and
// the weekly count (count.mjs). The gate's boundaries are tested just below, at and above each limit, then as properties.
import { readFileSync } from 'node:fs'
import fc from 'fast-check'
import { parse } from 'yaml'
import { describe, expect, test } from 'vitest'
import { areaOf, generatedPatterns, isSecurityCore, makeClassifier, ratio, showRatio } from './classify.mjs'
import { countFiles, countLines, fastestGrowing, renderMarkdown } from './count.mjs'
import { renderKnip } from './knip-summary.mjs'
import { parseNumstat } from './numstat.mjs'
import { CORE_RATIO_LIMIT, HARD_LIMIT, LARGE_PR_LABEL, RATIO_LIMIT, SOFT_LIMIT, judge, renderSummary } from './pr-size.mjs'

const REPO_ATTRIBUTES = readFileSync(new URL('../../../.gitattributes', import.meta.url), 'utf8')
const classify = makeClassifier(REPO_ATTRIBUTES)

/** A changed file for judge(): `lines` added, none deleted, unless given. */
const entry = (path, added, deleted = 0, extra = {}) => ({ path, added, deleted, binary: false, ...extra })
const PRODUCT = 'app/src/screens/thing.ts'
const TEST = 'app/src/screens/thing.test.ts'
const CORE_PRODUCT = 'app/server/outbox/send.ts'
const CORE_TEST = 'app/server/outbox/send.test.ts'
const judged = (entries, labels = []) => judge({ entries, labels, classify })

describe('classify', () => {
  test.each([
    ['app/src/screens/thing.ts', 'product', 'src'],
    ['app/src/screens/Thing.tsx', 'product', 'src'],
    ['app/scripts/check-icons.mjs', 'product', 'scripts'],
    ['app/server/outbox/send.ts', 'product', 'server'],
    ['app/server/outbox/send.test.ts', 'test', 'server'],
    ['app/src/shared.property.test.ts', 'test', 'src'],
    ['app/e2e/ship/needs-you-cards.spec.ts', 'test', 'e2e'],
    ['app/evals/product.ts', 'test', 'evals'],
    ['app/test/upstreams/shopify/server.ts', 'test', 'test'],
    ['app/hub/oauth/testing/h0-core.ts', 'test', 'hub'],
    ['app/vite.config.ts', 'product', '(app root)'],
    ['tools/thing.mjs', 'product', 'tools'],
  ])('%s is %s code in area %s', (path, kind, area) => {
    expect(classify(path)).toEqual({ kind, area })
  })
  test.each([
    ['app/package-lock.json', 'not-code'],
    ['app/README.md', 'not-code'],
    ['app/src/index.css', 'not-code'],
    ['app/server/migrations/0001_init.sql', 'not-code'],
    ['app/src/data.json', 'not-code'],
    ['app/dist/index.js', 'excluded'],
    ['app/node_modules/x/index.js', 'excluded'],
    ['app/public/app.js', 'excluded'],
    ['app/worker-configuration.d.ts', 'declaration'],
    ['app/src/vendor.min.js', 'generated'],
    ['app/src/api.generated.ts', 'generated'],
    ['app/test/upstreams/shopify/recordings/fixture/dataset.ts', 'attributes'],
    ['app/hub/worker-configuration.d.ts', 'declaration'],
  ])('%s is not counted (%s)', (path, reason) => {
    expect(classify(path)).toMatchObject({ kind: 'skip', reason })
  })
  test('the repo\'s .gitattributes marks the recorded dataset and the 4 worker-configuration files, and nothing else', () => {
    expect(generatedPatterns(REPO_ATTRIBUTES).sort()).toEqual([
      'app/hub/worker-configuration.d.ts',
      'app/runner/harness/worker-configuration.d.ts',
      'app/server/worker-configuration.d.ts',
      'app/test/upstreams/shopify/recordings/fixture/dataset.ts',
      'app/worker-configuration.d.ts',
    ])
  })
  test('the other recorded and fixture datasets stay counted: they are hand-written', () => {
    expect(classify('app/test/upstreams/shopify/recordings/hand/dataset.ts').kind).toBe('test')
    expect(classify('app/evals/dictation/dataset.ts').kind).toBe('test')
  })
  test('.gitattributes: set, =true, unset and comments; globs match inside a folder or across folders', () => {
    const text = ['# note', 'a/one.ts linguist-generated', 'a/two.ts linguist-generated=true', 'a/three.ts linguist-generated=false',
      'a/four.ts linguist-generated -linguist-generated', 'a/five.ts text eol=lf', '*.snap.ts linguist-generated', 'rec/**/out.ts linguist-generated', ''].join('\n')
    expect(generatedPatterns(text)).toEqual(['a/one.ts', 'a/two.ts', '*.snap.ts', 'rec/**/out.ts'])
    const c = makeClassifier(text)
    expect(c('a/one.ts').reason).toBe('attributes')
    expect(c('a/three.ts').kind).toBe('product')
    expect(c('deep/er/x.snap.ts').reason).toBe('attributes')
    expect(c('rec/out.ts').reason).toBe('attributes')
    expect(c('rec/a/b/out.ts').reason).toBe('attributes')
    expect(c('other/rec/out.ts').kind).toBe('product')
  })
  test.each(['/a/b.ts linguist-generated', 'a/[ab].ts linguist-generated', 'a/?.ts linguist-generated', '"a b.ts" linguist-generated'])(
    '.gitattributes: %s throws instead of silently matching nothing', line => {
      expect(() => generatedPatterns(line)).toThrow(/can't read the pattern/)
    })
  test('areas and the security core', () => {
    expect(areaOf('app/hub/oauth/flow.ts')).toBe('hub')
    expect(areaOf('app/vite.config.ts')).toBe('(app root)')
    expect(areaOf('README.md')).toBe('(repo root)')
    expect(areaOf('docs/a/b.md')).toBe('docs')
    expect(isSecurityCore('app/hub/oauth/flow.test.ts')).toBe(true)
    expect(isSecurityCore('app/server/auth/jwt.ts')).toBe(true)
    expect(isSecurityCore('app/runner/src/guards/net.ts')).toBe(true)
    expect(isSecurityCore('app/src/screens/thing.ts')).toBe(false)
    expect(isSecurityCore('app/server/people/list.ts')).toBe(false)
  })
  test('ratio is undefined when there are no product lines', () => {
    expect(ratio(10, 0)).toBeNull()
    expect(ratio(0, 0)).toBeNull()
    expect(showRatio(null)).toBe('undefined')
    expect(showRatio(ratio(3, 2))).toBe('1.50')
  })
})

describe('numstat', () => {
  test('plain, renamed, rename with edits and binary entries', () => {
    const text = ['3\t1\tapp/a.ts', '0\t0\t', 'app/old.ts', 'app/new.ts', '5\t2\t', 'app/x.ts', 'app/y.ts', '-\t-\tapp/logo.png', ''].join('\0')
    expect(parseNumstat(text)).toEqual([
      { added: 3, deleted: 1, binary: false, path: 'app/a.ts' },
      { added: 0, deleted: 0, binary: false, path: 'app/new.ts', oldPath: 'app/old.ts' },
      { added: 5, deleted: 2, binary: false, path: 'app/y.ts', oldPath: 'app/x.ts' },
      { added: 0, deleted: 0, binary: true, path: 'app/logo.png' },
    ])
  })
  test('a path with a tab or a space survives', () => {
    expect(parseNumstat('1\t0\tapp/a b\tc.ts\0')).toEqual([{ added: 1, deleted: 0, binary: false, path: 'app/a b\tc.ts' }])
  })
  test('an empty diff is no entries; garbage and a cut-off rename throw', () => {
    expect(parseNumstat('')).toEqual([])
    expect(() => parseNumstat('oops\0')).toThrow(/can't read/)
    expect(() => parseNumstat('0\t0\t\0app/old.ts\0')).toThrow(/missing a path/)
  })
})

describe('the PR size gate: limits', () => {
  // Product lines just below, at and above each limit. "Over" the limit warns or fails; "at" it is still fine.
  test.each([
    [0, 'ok', false], [SOFT_LIMIT - 1, 'ok', false], [SOFT_LIMIT, 'ok', false], [SOFT_LIMIT + 1, 'soft', false],
    [HARD_LIMIT - 1, 'soft', false], [HARD_LIMIT, 'soft', false], [HARD_LIMIT + 1, 'hard', true],
    [HARD_LIMIT + 1000, 'hard', true],
  ])('%i product lines: %s (fails: %s)', (lines, level, fails) => {
    const r = judged([entry(PRODUCT, lines)])
    expect(r.product).toBe(lines)
    expect(r.level).toBe(level)
    expect(r.failures.length > 0).toBe(fails)
    expect(r.warnings.length > 0).toBe(level === 'soft')
  })
  test('the large-pr label lets a PR over the hard limit pass, with a warning; the limit is unchanged at and below it', () => {
    const over = judged([entry(PRODUCT, HARD_LIMIT + 1)], [LARGE_PR_LABEL, 'other'])
    expect(over.level).toBe('hard-labelled')
    expect(over.failures).toEqual([])
    expect(over.warnings).toHaveLength(1)
    expect(judged([entry(PRODUCT, HARD_LIMIT)], [LARGE_PR_LABEL]).level).toBe('soft')
    expect(judged([entry(PRODUCT, SOFT_LIMIT)], [LARGE_PR_LABEL]).level).toBe('ok')
    // Another label, or the name in another case, is not the exception.
    expect(judged([entry(PRODUCT, HARD_LIMIT + 1)], ['Large-PR', 'large']).level).toBe('hard')
  })
  test('added and deleted lines both count, split across files', () => {
    const r = judged([entry('app/src/a.ts', 200, 100), entry('app/src/b.ts', 50, 51)])
    expect(r.product).toBe(401)
    expect(r.level).toBe('soft')
  })
  test('test lines never count against the product limit', () => {
    const r = judged([entry(TEST, 5000), entry(PRODUCT, SOFT_LIMIT)])
    expect(r).toMatchObject({ product: SOFT_LIMIT, test: 5000, level: 'ok' })
  })
  test('generated files, recorded data, declarations, lockfiles and docs are not counted, and are shown apart', () => {
    const r = judged([
      entry(PRODUCT, SOFT_LIMIT),
      entry('app/test/upstreams/shopify/recordings/fixture/dataset.ts', 20000),
      entry('app/worker-configuration.d.ts', 3000),
      entry('app/src/x.generated.ts', 70),
      entry('app/package-lock.json', 900),
      entry('docs/plan.md', 400),
    ])
    expect(r).toMatchObject({ product: SOFT_LIMIT, test: 0, level: 'ok', notCounted: { generated: 23070, other: 1300 } })
  })
  test('a pure move adds nothing; a move with edits counts the edits; a plain edit of the same size does count', () => {
    const moved = judged([entry('app/src/new/big.ts', 0, 0, { oldPath: 'app/src/old/big.ts' })])
    expect(moved).toMatchObject({ product: 0, moved: 1, level: 'ok' })
    const movedAndEdited = judged([entry('app/src/new/big.ts', 30, 10, { oldPath: 'app/src/old/big.ts' })])
    expect(movedAndEdited).toMatchObject({ product: 40, moved: 0 })
    expect(judged([entry('app/src/new/big.ts', 900)]).level).toBe('hard')
  })
  test('a binary file adds nothing', () => {
    expect(judged([entry('app/src/logo.ts', 0, 0, { binary: true })]).product).toBe(0)
  })
  test('an empty PR is fine', () => {
    expect(judged([])).toMatchObject({ product: 0, test: 0, level: 'ok', failures: [], warnings: [] })
  })
})

describe('the PR size gate: ratio warning', () => {
  const ratioWarnings = r => r.warnings.filter(w => w.startsWith('Test lines'))
  test.each([
    // [product, test, expected warning]; the limit is 2.0 outside the core. At the limit is quiet.
    [100, 199, false], [100, 200, false], [100, 201, true], [1, 3, true],
  ])('outside the core: %i product, %i test lines, warns: %s', (p, t, warns) => {
    const r = judged([entry(PRODUCT, p), entry(TEST, t)])
    expect(ratioWarnings(r)).toHaveLength(warns ? 1 : 0)
    expect(r.failures).toEqual([])
  })
  test.each([
    [100, 299, false], [100, 300, false], [100, 301, true], [100, 250, false],
  ])('inside the core: %i product, %i test lines, warns: %s (limit 3.0)', (p, t, warns) => {
    const r = judged([entry(CORE_PRODUCT, p), entry(CORE_TEST, t)])
    expect(ratioWarnings(r)).toHaveLength(warns ? 1 : 0)
  })
  test('the same 2.5 ratio warns outside the core and is quiet inside it', () => {
    expect(ratioWarnings(judged([entry(PRODUCT, 100), entry(TEST, 250)]))).toHaveLength(1)
    expect(ratioWarnings(judged([entry(CORE_PRODUCT, 100), entry(CORE_TEST, 250)]))).toHaveLength(0)
  })
  test('a PR with both is judged per side: a heavy core test does not hide a heavy test elsewhere', () => {
    const r = judged([entry(PRODUCT, 100), entry(TEST, 250), entry(CORE_PRODUCT, 100), entry(CORE_TEST, 350)])
    expect(ratioWarnings(r)).toHaveLength(2)
  })
  test('no product lines: the ratio is undefined and never warns, however many test lines', () => {
    const r = judged([entry(TEST, 5000), entry(CORE_TEST, 5000)])
    expect(ratioWarnings(r)).toEqual([])
    expect(renderSummary(r)).toContain('| All | 0 | 10000 | undefined |')
    expect(renderSummary(r)).not.toMatch(/Infinity|NaN/)
  })
  test('the limits are 2.0 and 3.0', () => {
    expect([RATIO_LIMIT, CORE_RATIO_LIMIT]).toEqual([2, 3])
  })
  test('the ratio warning never fails the check', () => {
    expect(judged([entry(PRODUCT, 10), entry(TEST, 4000)]).failures).toEqual([])
  })
})

describe('the PR size gate: summary', () => {
  test('shows product and test lines side by side, the status, and holds no file names', () => {
    const r = judged([entry(PRODUCT, 500), entry(TEST, 700), entry('app/test/upstreams/shopify/recordings/fixture/dataset.ts', 9)])
    const text = renderSummary(r)
    expect(text).toContain('### PR size: 500 product lines, over the soft limit of 400')
    expect(text).toContain('| All | 500 | 700 | 1.40 |')
    expect(text).toContain('| Security core | 0 | 0 | undefined |')
    expect(text).toContain('9 lines in generated and recorded files')
    expect(text).not.toMatch(/thing\.ts|dataset/)
  })
  test('a failure says how to get past it', () => {
    const text = renderSummary(judged([entry(PRODUCT, HARD_LIMIT + 1)]))
    expect(text).toContain('fails')
    expect(text).toContain('large-pr')
  })
})

describe('the PR size gate: properties', () => {
  const file = fc.record({
    path: fc.constantFrom(PRODUCT, TEST, CORE_PRODUCT, CORE_TEST, 'app/hub/oauth/flow.ts', 'app/e2e/a.spec.ts', 'docs/a.md', 'app/package-lock.json',
      'app/worker-configuration.d.ts', 'app/test/upstreams/shopify/recordings/fixture/dataset.ts'),
    added: fc.nat(2000),
    deleted: fc.nat(2000),
    binary: fc.constant(false),
  })
  const files = fc.array(file, { maxLength: 12 })
  const labels = fc.subarray([LARGE_PR_LABEL, 'wasim-approved', 'bug'])

  test('the level follows the product total exactly', () => {
    fc.assert(fc.property(files, labels, (entries, ls) => {
      const r = judged(entries, ls)
      const expected = r.product > HARD_LIMIT ? (ls.includes(LARGE_PR_LABEL) ? 'hard-labelled' : 'hard') : r.product > SOFT_LIMIT ? 'soft' : 'ok'
      expect(r.level).toBe(expected)
      expect(r.failures.length > 0).toBe(expected === 'hard')
    }), { numRuns: 300 })
  })
  test('the product total is the added plus deleted lines of the product files, and nothing else', () => {
    fc.assert(fc.property(files, entries => {
      const expected = entries.filter(e => classify(e.path).kind === 'product').reduce((n, e) => n + e.added + e.deleted, 0)
      expect(judged(entries).product).toBe(expected)
    }), { numRuns: 300 })
  })
  test('adding generated, recorded, lockfile or doc changes never changes the verdict', () => {
    const noise = fc.array(fc.record({
      path: fc.constantFrom('app/package-lock.json', 'docs/a.md', 'app/worker-configuration.d.ts', 'app/test/upstreams/shopify/recordings/fixture/dataset.ts', 'app/src/x.generated.ts'),
      added: fc.nat(100000), deleted: fc.nat(100000), binary: fc.constant(false),
    }), { maxLength: 6 })
    fc.assert(fc.property(files, noise, labels, (entries, extra, ls) => {
      const [a, b] = [judged(entries, ls), judged([...entries, ...extra], ls)]
      expect([b.product, b.test, b.level, b.warnings, b.failures]).toEqual([a.product, a.test, a.level, a.warnings, a.failures])
    }), { numRuns: 300 })
  })
  test('a pure move never changes the verdict', () => {
    const moves = fc.array(fc.constantFrom(PRODUCT, TEST, CORE_PRODUCT).map(p => entry(p, 0, 0, { oldPath: `old/${p}` })), { maxLength: 6 })
    fc.assert(fc.property(files, moves, labels, (entries, extra, ls) => {
      const [a, b] = [judged(entries, ls), judged([...entries, ...extra], ls)]
      expect([b.product, b.test, b.level, b.failures]).toEqual([a.product, a.test, a.level, a.failures])
    }), { numRuns: 300 })
  })
  test('more product lines never lower the level', () => {
    const rank = { ok: 0, soft: 1, 'hard-labelled': 2, hard: 2 }
    fc.assert(fc.property(files, fc.nat(1500), labels, (entries, more, ls) => {
      const a = judged(entries, ls)
      const b = judged([...entries, entry(PRODUCT, more)], ls)
      expect(rank[b.level]).toBeGreaterThanOrEqual(rank[a.level])
    }), { numRuns: 300 })
  })
  test('the ratio is never infinite or NaN in the summary', () => {
    fc.assert(fc.property(files, entries => {
      expect(renderSummary(judged(entries))).not.toMatch(/Infinity|NaN/)
    }), { numRuns: 300 })
  })
  test('no limit is ever lowered: a PR at the soft limit with the label is still ok', () => {
    fc.assert(fc.property(labels, ls => {
      expect(judged([entry(PRODUCT, SOFT_LIMIT)], ls).level).toBe('ok')
      expect(judged([entry(PRODUCT, HARD_LIMIT + 1)], ls).level).toBe(ls.includes(LARGE_PR_LABEL) ? 'hard-labelled' : 'hard')
    }), { numRuns: 100 })
  })
})

describe('the weekly count', () => {
  const lines = [
    { path: 'app/server/a.ts', lines: 100 }, { path: 'app/server/a.test.ts', lines: 250 },
    { path: 'app/src/b.tsx', lines: 40 }, { path: 'app/e2e/c.spec.ts', lines: 60 },
    { path: 'app/test/upstreams/shopify/recordings/fixture/dataset.ts', lines: 21000 },
    { path: 'app/worker-configuration.d.ts', lines: 9000 }, { path: 'app/package-lock.json', lines: 0 },
  ]
  test('totals per area, with generated and recorded files reported apart', () => {
    const c = countFiles(lines, classify)
    expect(c.areas.get('server')).toMatchObject({ product: 100, test: 250, productFiles: 1, testFiles: 1, ratio: 2.5 })
    expect(c.areas.get('src')).toMatchObject({ product: 40, test: 0, ratio: 0 })
    expect(c.areas.get('e2e')).toMatchObject({ product: 0, test: 60, ratio: null })
    expect(c.total).toMatchObject({ product: 140, test: 310 })
    expect(c.skipped.attributes).toMatchObject({ files: 1, lines: 21000 })
    expect(c.skipped.declaration).toMatchObject({ files: 1, lines: 9000 })
    expect(c.skipped['not-code']).toBeUndefined()
  })
  test('the report names the recorded file, shows undefined ratios and holds no Infinity', () => {
    const text = renderMarkdown({ counts: countFiles(lines, classify), growth: [], growthDays: 7, head: 'abcdef1234567890' })
    expect(text).toContain('at `abcdef123456`')
    expect(text).toContain('| e2e | 0 | 60 | 0 | 1 | undefined |')
    expect(text).toContain('`app/test/upstreams/shopify/recordings/fixture/dataset.ts`: 21,000 lines')
    expect(text).not.toMatch(/Infinity|NaN/)
  })
  test('lines are the non-blank ones', () => {
    expect(countLines('a\n\n  \nb\n')).toBe(2)
    expect(countLines('')).toBe(0)
  })
  test('fastest growing: net lines added to counted files only, biggest first, ties by name, shrinking files out', () => {
    const e = (path, added, deleted) => ({ path, added, deleted, binary: false })
    const top = fastestGrowing([e('app/server/a.ts', 50, 10), e('app/server/b.ts', 40, 0), e('app/server/c.ts', 5, 50), e('app/package-lock.json', 9000, 0),
      e('app/test/upstreams/shopify/recordings/fixture/dataset.ts', 9000, 0), e('app/server/a.test.ts', 100, 0)], classify, 2)
    expect(top.map(t => [t.path, t.net, t.kind])).toEqual([['app/server/a.test.ts', 100, 'test'], ['app/server/a.ts', 40, 'product']])
    expect(fastestGrowing([e('app/server/b.ts', 40, 0), e('app/server/a.ts', 40, 0)], classify, 5).map(t => t.path)).toEqual(['app/server/a.ts', 'app/server/b.ts'])
  })
  test('with no old commit the growth section says so', () => {
    expect(renderMarkdown({ counts: countFiles([], classify), growth: null, growthDays: 7 })).toContain('No commit that old')
  })
})

describe('the knip summary', () => {
  const issue = (file, exports = 0, types = 0, files = false) => ({
    file, files: files ? [{ name: file }] : [],
    exports: Array.from({ length: exports }, (_, i) => ({ name: `e${i}` })), types: Array.from({ length: types }, (_, i) => ({ name: `t${i}` })),
  })
  test('counts per kind and per area, lists unused files, and ranks the files with the most', () => {
    const text = renderKnip([issue('server/a.ts', 3, 1), issue('server/b.ts', 1), issue('src/c.ts', 0, 2), issue('src/dead.ts', 0, 0, true), issue('hub/clean.ts')], '6.47.0')
    expect(text).toContain('## Unused code (knip 6.47.0)')
    expect(text).toContain('- Unused files: 1')
    expect(text).toContain('- Unused exports: 4')
    expect(text).toContain('- Unused exported types: 3')
    expect(text).toContain('- `src/dead.ts`')
    expect(text).toContain('| server | 4 | 1 |')
    expect(text).toContain('| src | 0 | 2 |')
    expect(text).not.toContain('hub')
    expect(text.indexOf('`server/a.ts`')).toBeLessThan(text.indexOf('`src/c.ts`'))
  })
  test('a clean report is all zeros with no tables', () => {
    const text = renderKnip([])
    expect(text).toContain('- Unused files: 0')
    expect(text).not.toContain('| Area |')
  })
})

describe('the workflows', () => {
  const read = name => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8')
  const report = parse(read('size-report.yml'))
  test('the weekly report runs on a weekly schedule and by hand, reads only, and needs no secret', () => {
    expect(report.on.schedule).toEqual([{ cron: '41 5 * * 1' }])
    expect(Object.keys(report.on)).toEqual(['schedule', 'workflow_dispatch'])
    expect(report.permissions).toEqual({ contents: 'read' })
    const text = JSON.stringify(report.jobs)
    expect(text).not.toMatch(/secrets\.|continue-on-error|\bgh (?:api|pr|issue)\b|git push/)
  })
  test('knip is pinned to an exact version and run with the committed config, with no install', () => {
    expect(report.env.KNIP_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    const step = report.jobs.report.steps.find(s => s.name === 'Unused code (knip)')
    expect(step.run).toContain('npx --yes "knip@$KNIP_VERSION" --config knip.json')
    expect(step.env.npm_config_ignore_scripts).toBe('true')
    expect(report.jobs.report.steps.some(s => /npm (?:ci|install)/.test(String(s.run)))).toBe(false)
    expect(JSON.parse(readFileSync(new URL('../../knip.json', import.meta.url), 'utf8')).entry.length).toBeGreaterThan(0)
  })
  test('the report reads the whole history for growth and fails only when knip crashes', () => {
    const checkout = report.jobs.report.steps.find(s => String(s.uses).startsWith('actions/checkout@'))
    expect(checkout.with).toMatchObject({ 'fetch-depth': 0, 'persist-credentials': false })
    expect(report.jobs.report.steps.find(s => s.name === 'Unused code (knip)').run).toContain('-gt 1')
  })
  test('pr-gates runs the size gate with live labels, and reads pull requests only', () => {
    const gates = parse(read('ci.yml')).jobs['pr-gates']
    expect(gates.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' })
    const step = gates.steps.find(s => s.name === 'PR size')
    expect(step.run).toContain('node app/scripts/size/pr-size.mjs')
    expect(step.run).toContain('issues/$PR/labels')
    expect(step['continue-on-error']).toBeUndefined()
    for (const s of gates.steps) expect(String(s.run ?? '')).not.toContain('${{')
    expect(gates.steps.findIndex(s => String(s.uses).startsWith('actions/checkout@'))).toBeLessThan(gates.steps.indexOf(step))
  })
})
