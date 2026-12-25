// The test inventory script's own fixtures: a removed id, a duplicate, a new skip and an empty project each
// fail; the same tests in a new layout pass. Inputs are built in memory in each reader's real shape.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { check, compare, FORMAT, main, markdown, parseDeclarations, removals, removalsMarkdown, toInventory } from './test-inventory.mjs'
import Reporter from './test-inventory-vitest-reporter.mjs'

const SCRIPT = fileURLToPath(new URL('./test-inventory.mjs', import.meta.url))

// A Playwright JSON report: files hold describes hold specs, each spec one test per project (and per repeat).
// `t` is [project, status] with status a result status, or 'listed' for a --list report.
const pwTest = ([projectName, status, skip]) => ({
  projectName,
  expectedStatus: status === 'skip-declared' ? 'skipped' : 'passed',
  annotations: skip ? [{ type: 'skip', description: skip }] : [],
  results: status === 'listed' || status === 'skip-declared' ? [] : [{ status, annotations: [] }],
})
const pwSpec = (file, title, ...tests) => ({ title, file, tests: tests.map(pwTest) })
const pwReport = (files, errors = []) => ({
  config: { rootDir: '/x/e2e' },
  suites: Object.entries(files).map(([file, specs]) => ({ title: file, file, specs: specs.filter(s => !s.describe), suites: specs.filter(s => s.describe).map(d => ({ title: d.describe, file, specs: d.specs, suites: [] })) })),
  errors,
})
const inv = tests => ({ format: FORMAT, errors: [], tests: tests.map(([project, file, title, status = 'passed', skip]) => ({ project, file, title, status, ...(skip ? { skip } : {}) })) })

// The old test-build job and its two legs, as reports.
const oldJob = pwReport({
  'api/a.spec.ts': [pwSpec('api/a.spec.ts', 'reads', ['api', 'passed']), pwSpec('api/a.spec.ts', 'writes', ['api', 'skipped', 'remote only'])],
  'real/b.spec.ts': [{ describe: 'menu', specs: [pwSpec('real/b.spec.ts', 'opens', ['real-desktop', 'passed'])] }],
  'smoke/c.spec.ts': [pwSpec('smoke/c.spec.ts', 'health', ['smoke', 'passed'])],
})
const legA = pwReport({
  'api/a.spec.ts': [pwSpec('api/a.spec.ts', 'reads', ['api', 'passed']), pwSpec('api/a.spec.ts', 'writes', ['api', 'skipped', 'remote only'])],
  'smoke/c.spec.ts': [pwSpec('smoke/c.spec.ts', 'health', ['smoke', 'passed'])],
})
const legB = pwReport({ 'real/b.spec.ts': [{ describe: 'menu', specs: [pwSpec('real/b.spec.ts', 'opens', ['real-desktop', 'passed'])] }] })
const both = (...reports) => {
  const invs = reports.map(r => toInventory(r))
  return { format: FORMAT, errors: invs.flatMap(i => i.errors), tests: invs.flatMap(i => i.tests) }
}

describe('reading the inputs', () => {
  test('a Playwright report: the describe joins the title, the skip keeps its reason', () => {
    expect(toInventory(oldJob).tests).toEqual([
      { project: 'api', file: 'api/a.spec.ts', title: 'reads', status: 'passed' },
      { project: 'api', file: 'api/a.spec.ts', title: 'writes', status: 'skipped', skip: 'remote only' },
      { project: 'real-desktop', file: 'real/b.spec.ts', title: 'menu › opens', status: 'passed' },
      { project: 'smoke', file: 'smoke/c.spec.ts', title: 'health', status: 'passed' },
    ])
  })
  test('a --list report is collected; a test skipped in its declaration is skipped even listed', () => {
    const r = toInventory(pwReport({ 'a.spec.ts': [pwSpec('a.spec.ts', 'x', ['desktop', 'listed']), pwSpec('a.spec.ts', 'y', ['desktop', 'skip-declared'])] }))
    expect(r.tests.map(t => t.status)).toEqual(['listed', 'skipped'])
  })
  test('a timed out or interrupted Playwright test counts as failed', () => {
    const r = toInventory(pwReport({ 'a.spec.ts': [pwSpec('a.spec.ts', 'x', ['desktop', 'timedOut']), pwSpec('a.spec.ts', 'y', ['desktop', 'interrupted'])] }))
    expect(r.tests.map(t => t.status)).toEqual(['failed', 'failed'])
  })
  test('a vitest list: paths relative to the root, the property seed dropped', () => {
    const r = toInventory([{ name: 'p > holds (with seed=-12345)', file: '/repo/app/server/p.test.ts', projectName: 'server' }], { root: '/repo/app' })
    expect(r.tests).toEqual([{ project: 'server', file: 'server/p.test.ts', title: 'p > holds', status: 'listed' }])
  })
  test('a vitest list path outside the root is refused, not guessed', () => {
    expect(() => toInventory([{ name: 'x', file: '/elsewhere/p.test.ts', projectName: 'node' }], { root: '/repo/app' })).toThrow(/outside \/repo\/app/)
  })
  test('--suite prefixes every project', () => {
    expect(toInventory(inv([['node', 'a.test.ts', 'x']]), { suite: 'contract-real' }).tests[0].project).toBe('contract-real/node')
  })
  test('anything else is refused', () => {
    expect(() => toInventory({ hello: 1 })).toThrow(/not a Playwright JSON report/)
    expect(() => toInventory(inv([['node', 'a.test.ts', 'x', 'maybe']]))).toThrow(/status "maybe"/)
  })
})

describe('compare', () => {
  test('the old job against its two legs: identical', () => {
    const r = compare(toInventory(oldJob), both(legA, legB), { require: ['api', 'real-desktop', 'smoke'] })
    expect(r).toMatchObject({ ok: true, before: 4, after: 4, removed: [], added: [], duplicated: [], newSkips: [], empty: [] })
  })
  test('a removed id fails', () => {
    const r = compare(toInventory(oldJob), toInventory(legA))
    expect(r.ok).toBe(false)
    expect(r.removed).toEqual(['[real-desktop] real/b.spec.ts › menu › opens'])
  })
  test('a duplicate (an id run in both legs) fails', () => {
    const r = compare(toInventory(oldJob), both(legA, legB, legB))
    expect(r.ok).toBe(false)
    expect(r.duplicated).toEqual(['[real-desktop] real/b.spec.ts › menu › opens (1 before, 2 after)'])
  })
  test('a new skip fails, with its reason', () => {
    const skipped = pwReport({ 'real/b.spec.ts': [{ describe: 'menu', specs: [pwSpec('real/b.spec.ts', 'opens', ['real-desktop', 'skipped', 'no api rows'])] }] })
    const r = compare(toInventory(oldJob), both(legA, skipped))
    expect(r.ok).toBe(false)
    expect(r.newSkips).toEqual(['[real-desktop] real/b.spec.ts › menu › opens (skip: no api rows)'])
  })
  test('a required project that is empty after fails', () => {
    const r = compare(toInventory(oldJob), both(legA, legB), { require: ['api', 'real-phone'] })
    expect(r.ok).toBe(false)
    expect(r.empty).toEqual(['real-phone'])
  })
  test('a project, file and title prefix selector', () => {
    const before = inv([['contract-real/node', 'src/c.test.ts', 'contract: mock > a'], ['contract-real/node', 'src/c.test.ts', 'contract: real > a']])
    expect(compare(before, before, { require: ['contract-real/node|src/c.test.ts|contract: real'] }).ok).toBe(true)
    const mockOnly = inv([['contract-real/node', 'src/c.test.ts', 'contract: mock > a']])
    expect(compare(mockOnly, mockOnly, { require: ['contract-real/node|src/c.test.ts|contract: real'] }).empty).toEqual(['contract-real/node|src/c.test.ts|contract: real'])
  })
  test('an added id fails', () => {
    const r = compare(toInventory(legA), both(legA, legB))
    expect(r.ok).toBe(false)
    expect(r.added).toEqual(['[real-desktop] real/b.spec.ts › menu › opens'])
  })
  test('repeats count: a test repeated twice before and once after is removed once', () => {
    const r = compare(inv([['api', 'a', 'x'], ['api', 'a', 'x']]), inv([['api', 'a', 'x']]))
    expect(r.removed).toEqual(['[api] a › x (2 before, 1 after)'])
  })
  test('a run error on either side fails', () => {
    const r = compare(toInventory(oldJob), both(legA, pwReport({}, [{ message: 'webServer exited early\nstack' }])))
    expect(r.ok).toBe(false)
    expect(r.errors).toEqual(['after: webServer exited early'])
  })
  test('two property runs with different seeds share their ids', () => {
    const run = seed => toInventory(inv([['server', 'p.test.ts', `p > holds (with seed=${seed})`]]))
    expect(compare(run(1), run(-99)).ok).toBe(true)
  })
  test('skips are not compared against a collected list, and the report says so', () => {
    const listed = pwReport({ 'api/a.spec.ts': [pwSpec('api/a.spec.ts', 'reads', ['api', 'listed']), pwSpec('api/a.spec.ts', 'writes', ['api', 'listed'])] })
    const r = compare(toInventory(listed), toInventory(pwReport({ 'api/a.spec.ts': [pwSpec('api/a.spec.ts', 'reads', ['api', 'passed']), pwSpec('api/a.spec.ts', 'writes', ['api', 'skipped', 'remote only'])] })))
    expect(r).toMatchObject({ ok: true, skipsCompared: false })
    expect(markdown(r)).toContain('New skips: not compared')
  })
})

describe('check', () => {
  const collected = inv([['api', 'a', 'x', 'listed'], ['api', 'a', 'y', 'listed']])
  test('a run of exactly the collected ids passes', () => {
    expect(check(inv([['api', 'a', 'x'], ['api', 'a', 'y', 'skipped', 'r']]), { collected, require: ['api'] }).ok).toBe(true)
  })
  test('a collected id that never ran fails', () => {
    expect(check(inv([['api', 'a', 'x']]), { collected }).missing).toEqual(['[api] a › y'])
  })
  test('a skipped test the collected list left out is allowed; a ran one is extra', () => {
    expect(check(inv([['api', 'a', 'x'], ['api', 'a', 'y'], ['api', 'a', 'z', 'skipped', 'r']]), { collected }).ok).toBe(true)
    expect(check(inv([['api', 'a', 'x'], ['api', 'a', 'y'], ['api', 'a', 'z']]), { collected }).extra).toEqual(['[api] a › z'])
  })
  test('a required project whose tests all skipped ran nothing', () => {
    expect(check(inv([['smoke', 'c', 'x', 'skipped', 'r']]), { require: ['smoke'] }).empty).toEqual(['smoke'])
  })
  test('a listed test in a run never ran', () => {
    expect(check(inv([['api', 'a', 'x', 'listed']])).notRun).toEqual(['[api] a › x'])
  })
})

describe('the command line', () => {
  // realpath: the child's cwd is the resolved path (macOS's /var is /private/var), and the list's paths must sit under it.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'test-inventory-')))
  const put = (name, data) => { const f = path.join(dir, name); writeFileSync(f, JSON.stringify(data)); return f }
  const run = (...args) => {
    try { return { code: 0, out: execFileSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }) } }
    catch (e) { return { code: e.status, out: `${e.stdout}${e.stderr}` } }
  }
  test('compare exits 0 on the same tests and writes the markdown', () => {
    const md = path.join(dir, 'diff.md')
    const r = run('compare', '--before', put('old.json', oldJob), '--after', put('a.json', legA), '--after', put('b.json', legB), '--require', 'real-desktop', '--markdown', md)
    expect(r.code).toBe(0)
    expect(readFileSync(md, 'utf8')).toContain('Test inventory: 4 before, 4 after. Identical.')
  })
  test('compare exits 1 on a finding and names it', () => {
    const r = run('compare', '--before', put('old.json', oldJob), '--after', put('a.json', legA))
    expect(r.code).toBe(1)
    expect(r.out).toContain('`[real-desktop] real/b.spec.ts › menu › opens`')
  })
  test('normalize writes an inventory; check reads it', () => {
    const out = path.join(dir, 'n.json')
    expect(run('normalize', put('list.json', [{ name: 'x', file: path.join(dir, 'a.test.ts'), projectName: 'node' }]), '--out', out).code).toBe(0)
    expect(JSON.parse(readFileSync(out, 'utf8')).tests).toEqual([{ project: 'node', file: 'a.test.ts', title: 'x', status: 'listed' }])
    expect(run('check', put('r.json', inv([['node', 'a.test.ts', 'x']])), '--collected', out, '--require', 'node').code).toBe(0)
  })
  test('normalize puts a suite\'s shards back together, and a shard that never reported fails by name', () => {
    const one = put('shard-1.json', inv([['node', 'a.test.ts', 'x'], ['server', 's.test.ts', 'row 1', 'failed']]))
    const two = put('shard-2.json', { ...inv([['node', 'b.test.ts', 'y', 'skipped', 'later']]), errors: ['boom'] })
    const out = path.join(dir, 'shards.json')
    expect(run('normalize', one, two, '--out', out).code).toBe(0)
    const whole = JSON.parse(readFileSync(out, 'utf8'))
    expect(whole.tests.map(t => `${t.file} ${t.title} ${t.status}`)).toEqual(['a.test.ts x passed', 's.test.ts row 1 failed', 'b.test.ts y skipped'])
    expect(whole.errors).toEqual(['boom'])
    const r = run('normalize', one, path.join(dir, 'shard-3.json'), '--out', out)
    expect(r.code).toBe(2)
    expect(r.out).toContain('shard-3.json')
  })
  test('compare --alias renames a project on both sides (an A/B that moves files to server-pure)', () => {
    const before = put('ab-before.json', inv([['server', 's.test.ts', 'x'], ['node', 'n.test.ts', 'y']]))
    const after = put('ab-after.json', inv([['server-pure', 's.test.ts', 'x'], ['node', 'n.test.ts', 'y']]))
    expect(run('compare', '--before', before, '--after', after).code).toBe(1)
    expect(run('compare', '--before', before, '--after', after, '--alias', 'server-pure=server').code).toBe(0)
    expect(run('compare', '--before', before, '--after', after, '--alias', 'server-pure').code).toBe(2)
  })
  test('removed exits 1 on an undeclared removal, 0 once it is declared', () => {
    const base = put('rb.json', inv([['node', 'a.test.ts', 'one', 'listed'], ['node', 'a.test.ts', 'two', 'listed']]))
    const head = put('rh.json', inv([['node', 'a.test.ts', 'one', 'listed']]))
    const r = run('removed', '--base', base, '--head', head)
    expect(r.code).toBe(1)
    expect(r.out).toContain('`[node] a.test.ts › two`')
    const declared = path.join(dir, 'declared.txt')
    writeFileSync(declared, 'node|a.test.ts|two -- a duplicate of one\n')
    expect(run('removed', '--base', base, '--head', head, '--declared', declared).code).toBe(0)
    writeFileSync(declared, 'node|a.test.ts|two\n')
    expect(run('removed', '--base', base, '--head', head, '--declared', declared).code).toBe(2)
  })
  test('usage errors and unreadable inputs exit 2', () => {
    expect(run('compare', '--before', 'missing.json', '--after', 'missing.json').code).toBe(2)
    expect(run('frobnicate').code).toBe(2)
    expect(() => main(['compare', '--before'])).toThrow(/needs a value/)
  })
})

describe('removed: base against head (CH-05 automated, PR-7)', () => {
  const base = inv([['node', 'a.test.ts', 'one', 'listed'], ['node', 'a.test.ts', 'two', 'listed'], ['server', 's.test.ts', 'x', 'listed'], ['server', 's.test.ts', 'x', 'listed']])
  test('the same tests, or more, pass', () => {
    expect(removals(base, base).ok).toBe(true)
    const more = removals(base, inv([...base.tests.map(t => [t.project, t.file, t.title, 'listed']), ['node', 'b.test.ts', 'new', 'listed']]))
    expect(more).toMatchObject({ ok: true, added: ['[node] b.test.ts › new'], undeclared: [] })
  })
  test('a dropped test, a dropped file and a dropped repeat each fail and are named', () => {
    const head = inv([['node', 'a.test.ts', 'one', 'listed'], ['server', 's.test.ts', 'x', 'listed']])
    const r = removals(base, head)
    expect(r.ok).toBe(false)
    expect(r.undeclared).toEqual(['[node] a.test.ts › two', '[server] s.test.ts › x (2 before, 1 after)'])
    expect(removals(base, inv([['server', 's.test.ts', 'x', 'listed'], ['server', 's.test.ts', 'x', 'listed']])).undeclared).toEqual(['[node] a.test.ts › one', '[node] a.test.ts › two'])
  })
  test('a declared removal passes and keeps its reason; a declaration that matches nothing fails', () => {
    const head = inv([['node', 'a.test.ts', 'one', 'listed'], ['server', 's.test.ts', 'x', 'listed'], ['server', 's.test.ts', 'x', 'listed']])
    const declared = parseDeclarations('# a comment\n\nnode|a.test.ts|two -- covered by b.test.ts › two\n')
    const r = removals(base, head, { declared })
    expect(r).toMatchObject({ ok: true, undeclared: [], declared: ['[node] a.test.ts › two (declared: covered by b.test.ts › two)'], unused: [] })
    const stale = removals(base, base, { declared })
    expect(stale).toMatchObject({ ok: false, unused: ['node|a.test.ts|two'] })
    expect(removalsMarkdown(stale)).toContain('Declared but not removed (a typo or a stale line): 1')
    // A file-wide selector covers every test of the file (the head has none left in it).
    const noFile = inv([['server', 's.test.ts', 'x', 'listed'], ['server', 's.test.ts', 'x', 'listed']])
    expect(removals(base, noFile, { declared: parseDeclarations('node|a.test.ts -- the file moved to b.test.ts') }).ok).toBe(true)
  })
  test('a declaration needs a reason', () => {
    expect(() => parseDeclarations('node|a.test.ts|two')).toThrow(/why it goes/)
    expect(() => parseDeclarations('node|a.test.ts|two -- ')).toThrow(/why it goes/)
    expect(() => parseDeclarations('|a.test.ts -- x')).toThrow(/project\|file/)
  })
  test('a declaration names a file or a test, never a whole project, and says how many ids it excused (round 1)', () => {
    for (const line of ['node -- every node test', 'node| -- x', 'node|a.test.ts| -- x', 'node|a.test.ts|* -- x', 'node|a.test.ts|t|u -- x']) {
      expect(() => parseDeclarations(line), line).toThrow(/project\|file/)
    }
    const big = inv([['node', 'a.test.ts', 'row 1', 'listed'], ['node', 'a.test.ts', 'row 2', 'listed'], ['node', 'a.test.ts', 'row 3', 'listed'], ['node', 'b.test.ts', 'kept', 'listed']])
    const twoGone = inv([['node', 'a.test.ts', 'row 1', 'listed'], ['node', 'b.test.ts', 'kept', 'listed']])
    // A file line while the file still has tests at the head is too broad, even though it matches the removals.
    const wide = removals(big, twoGone, { declared: parseDeclarations('node|a.test.ts -- rows 2 and 3 folded into row 1') })
    expect(wide).toMatchObject({ ok: false, undeclared: [], tooBroad: ['node|a.test.ts: the head still has 1 test(s) in this file; name each removed test'] })
    expect(removalsMarkdown(wide)).toContain('Declarations too broad: 1')
    // The file gone whole: the file line is fine, and its count says what it excused.
    const fileGone = removals(big, inv([['node', 'b.test.ts', 'kept', 'listed']]), { declared: parseDeclarations('node|a.test.ts -- moved to c.test.ts') })
    expect(fileGone).toMatchObject({ ok: true, perDeclaration: ['node|a.test.ts: 3 id(s)'] })
    // A title is exact, not a prefix: `row` names no test.
    expect(removals(big, twoGone, { declared: parseDeclarations('node|a.test.ts|row -- x') })).toMatchObject({ ok: false, unused: ['node|a.test.ts|row'] })
    const exact = removals(big, twoGone, { declared: parseDeclarations('node|a.test.ts|row 2 -- x\nnode|a.test.ts|row 3 -- y') })
    expect(exact).toMatchObject({ ok: true, perDeclaration: ['node|a.test.ts|row 2: 1 id(s)', 'node|a.test.ts|row 3: 1 id(s)'] })
    // A stem (`*`) is for one test whose title varies; matching two is too broad.
    expect(removals(big, twoGone, { declared: parseDeclarations('node|a.test.ts|row * -- x') })).toMatchObject({ ok: false, tooBroad: ['node|a.test.ts|row *: a title stem may excuse one id, it matched 2; name each test'] })
    const seeded = inv([['server', 'r.test.ts', 'round trip (seed 81723)', 'listed']])
    expect(removals(seeded, inv([['server', 'r.test.ts', 'round trip', 'listed']]), { declared: parseDeclarations('server|r.test.ts|round trip (seed* -- the seed left the title') })).toMatchObject({ ok: true, perDeclaration: ['server|r.test.ts|round trip (seed*: 1 id(s)'] })
  })
  test('a UUID in a title reads as <uuid>, so two collects of a test that names a random path match', () => {
    const one = toInventory(inv([['hub/workers', 'h.test.ts', 'GET /03e7fba3-41d5-4359-8738-a438814c7d29 is 404', 'listed']]))
    const two = toInventory(inv([['hub/workers', 'h.test.ts', 'GET /66FF931B-9328-471a-90ad-c698b6fc809b is 404', 'listed']]))
    expect(one.tests[0].title).toBe('GET /<uuid> is 404')
    expect(removals(one, two).ok).toBe(true)
  })
  test('a run error on either side fails', () => {
    expect(removals({ ...base, errors: ['boom'] }, base)).toMatchObject({ ok: false, errors: ['base: boom'] })
  })
})

describe('the Vitest reporter', () => {
  const restore = ({ out, suite }) => {
    if (out === undefined) delete process.env.TEST_INVENTORY_OUT
    else process.env.TEST_INVENTORY_OUT = out
    if (suite === undefined) delete process.env.TEST_INVENTORY_SUITE
    else process.env.TEST_INVENTORY_SUITE = suite
  }
  const testCase = (projectName, fullName, state, extra = {}) => ({
    project: { name: projectName }, fullName, options: { mode: extra.mode ?? 'run' }, result: () => ({ state, note: extra.note }),
  })
  const mod = (relativeModuleId, cases, state = 'passed') => ({
    relativeModuleId, project: { name: 'node' }, state: () => state, children: { allTests: () => cases.values() },
  })
  test('writes each test with its project, the seed dropped, a skip with its note, and a file that failed to load', () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'test-inventory-reporter-')), 'inv.json')
    // CI's unit job runs this reporter too, with its own TEST_INVENTORY_OUT: this worker's copy is put back after.
    const saved = { out: process.env.TEST_INVENTORY_OUT, suite: process.env.TEST_INVENTORY_SUITE }
    process.env.TEST_INVENTORY_OUT = out
    process.env.TEST_INVENTORY_SUITE = 'contract-real'
    try {
      new Reporter().onTestRunEnd([
        mod('src/a.test.ts', [testCase('node', 'a > holds (with seed=7)', 'passed'), testCase('node', 'a > later', 'skipped', { note: 'not yet', mode: 'skip' })]),
        mod('src/broken.test.ts', [], 'failed'),
      ], [{ message: 'unhandled rejection\nat x' }])
    } finally {
      restore(saved)
    }
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      format: FORMAT,
      errors: ['unhandled rejection'],
      tests: [
        { project: 'contract-real/node', file: 'src/a.test.ts', title: 'a > holds', status: 'passed' },
        { project: 'contract-real/node', file: 'src/a.test.ts', title: 'a > later', status: 'skipped', skip: 'not yet' },
        { project: 'contract-real/node', file: 'src/broken.test.ts', title: '(the file failed to load)', status: 'failed' },
      ],
    })
  })
  test('refuses to start without TEST_INVENTORY_OUT', () => {
    const saved = { out: process.env.TEST_INVENTORY_OUT, suite: process.env.TEST_INVENTORY_SUITE }
    delete process.env.TEST_INVENTORY_OUT
    try { expect(() => new Reporter()).toThrow(/TEST_INVENTORY_OUT/) } finally { restore(saved) }
  })
})
