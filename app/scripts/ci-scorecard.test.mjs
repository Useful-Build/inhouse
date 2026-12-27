// The CI scorecard's and flake ledger's pure parts, on runs, jobs and logs in GitHub's own shapes.
import { describe, expect, test } from 'vitest'
import { areaOf, issueText, jobLogArgs, kindOf, ledgerMarkdown, nextForPr, onMainNow, parseFailures, percentile, replayText, repoPath, scorecard, scorecardMarkdown, shadowMarkdown, shadowMisses, shadowRelevant, staleHit, summarizeRun } from './ci-scorecard.mjs'

const T0 = Date.parse('2026-12-04T10:00:00Z')
const at = min => new Date(T0 + min * 60_000).toISOString()
// A job queued at `queued`, started at `start`, done at `end` (minutes from the run's creation).
const job = (name, queued, start, end, conclusion = 'success', steps = []) => ({ id: name.length, name, conclusion, created_at: at(queued), started_at: at(start), completed_at: at(end), steps })
const skipped = name => ({ id: 0, name, conclusion: 'skipped', created_at: at(0), started_at: at(0), completed_at: at(0), steps: [] })
const run = (id, event, conclusion) => ({ id, event, conclusion, run_attempt: 1, created_at: at(0) })

const fullJobs = (wait = 0) => [
  job('changes', 0, 0, 0.3),
  ...[1, 2, 3, 4].map(n => job(`e2e (${n}/4)`, 0.3, 0.5 + wait, 10)),
  job('unit', 0.3, 0.5, 9, 'success', [{ name: 'Run node --version && npm run test:unit', conclusion: 'success', started_at: at(1), completed_at: at(9) }]),
  job('test-build (api)', 0.3, 0.5, 12), job('test-build (real)', 0.3, 0.5, 14),
  job('hub', 0.3, 0.5, 2), job('runner', 0.3, 0.5, 7), job('ignore-scripts', 0.3, 0.5, 1),
  skipped('fast'), job('ci', 14, 15, 15.2), job('pr-gates', 0, 0, 0.2),
]

describe('summarizeRun', () => {
  test('a full run: green at the end of ci, job-minutes, the longest wait, the slowest job, the unit step', () => {
    const s = summarizeRun(run(1, 'pull_request', 'success'), fullJobs(3))
    expect(s).toMatchObject({ kind: 'full', green: 15.2, wait: 3.2, slowest: { name: 'test-build (real)' }, unitStep: 8 })
    expect(s.jobMinutes).toBeCloseTo(0.3 + 4 * 6.5 + 8.5 + 11.5 + 13.5 + 1.5 + 6.5 + 0.5 + 0.2 + 0.2)
  })
  test('a fast run (a fleet or draft PR), a docs run, and a run cancelled before its suite', () => {
    const fast = [job('changes', 0, 0, 0.3), ...['e2e (1/4)', 'unit', 'test-build (api)', 'test-build (real)'].map(skipped), job('fast', 0.3, 0.5, 6), job('hub', 0.3, 0.5, 2), job('ci', 6, 6.2, 6.3)]
    expect(summarizeRun(run(2, 'pull_request', 'success'), fast).kind).toBe('fast')
    const docs = [job('changes', 0, 0, 0.3), ...['e2e (1/4)', 'unit', 'test-build', 'fast', 'hub'].map(skipped), job('ci', 0.3, 0.5, 0.6)]
    expect(summarizeRun(run(3, 'pull_request', 'success'), docs).kind).toBe('docs')
    expect(summarizeRun(run(4, 'pull_request', 'failure'), [job('changes', 0, 0, 0.3, 'failure')]).kind).toBe('other')
  })
  test('a proven run (its proof job carried an earlier run\'s test ids) is proven, not docs', () => {
    const suiteSkipped = ['e2e (1/8)', 'visual', 'unit (1/4)', 'test-build (api)', 'fast', 'hub'].map(skipped)
    const proof = carried => job('proof', 0, 0, 0.3, 'success', [{ name: "Carry the proving run's test ids", conclusion: carried ? 'success' : 'skipped' }])
    const jobs = carried => [job('changes', 0, 0, 0.3), proof(carried), ...suiteSkipped, job('ci', 0.4, 0.5, 0.6)]
    expect(summarizeRun(run(10, 'merge_group', 'success'), jobs(true)).kind).toBe('proven')
    expect(summarizeRun(run(11, 'pull_request', 'success'), jobs(false)).kind).toBe('docs')
    const card = scorecard([summarizeRun(run(12, 'merge_group', 'success'), jobs(true))])
    expect(card.merge_group).toMatchObject({ provenRuns: 1, provenGreenP50: 0.6, greenFullRuns: 0 })
  })
  test('the unit suite in shards: still a full or a fast run, and the unit step is the longest shard\'s', () => {
    const shards = [5, 7, 4, 6].map((end, i) => job(`unit (${i + 1}/4)`, 0.3, 0.5, end, 'success', [{ name: `Run node --version && npm run test:unit -- --shard=${i + 1}/4`, conclusion: 'success', started_at: at(1), completed_at: at(end) }]))
    const full = [...fullJobs().filter(j => j.name !== 'unit'), ...shards]
    expect(summarizeRun(run(7, 'merge_group', 'success'), full)).toMatchObject({ kind: 'full', unitStep: 6 })
    expect(summarizeRun(run(8, 'merge_group', 'failure'), [...full, skipped('unit (1/4)')]).kind).toBe('other')
    const fast = [job('changes', 0, 0, 0.3), ...['e2e (1/4)', 'test-build (api)'].map(skipped), ...shards, job('fast', 0.3, 0.5, 6), job('ci', 7, 7.2, 7.3)]
    expect(summarizeRun(run(9, 'pull_request', 'success'), fast).kind).toBe('fast')
  })
  test('the unit step inside e2e (4/4), before the unit job, and never a skipped one', () => {
    const steps = n => [{ name: 'Run node --version && npm run test:unit', conclusion: n === 4 ? 'success' : 'skipped', started_at: at(n === 4 ? 1 : 0), completed_at: at(n === 4 ? 13 : 0) }]
    const jobs = [job('changes', 0, 0, 0.3), ...[1, 2, 3, 4].map(n => job(`e2e (${n}/4)`, 0.3, 0.5, 19, 'success', steps(n))), job('test-build', 0.3, 0.5, 25), skipped('fast'), job('ci', 25, 25.1, 25.2)]
    expect(summarizeRun(run(5, 'merge_group', 'success'), jobs).unitStep).toBe(12)
  })
  test('a push whose ready PR covers it is covered, not docs, and stays out of the runner wait figures', () => {
    const jobs = [job('changes', 0, 0, 0.3), ...['e2e (1/4)', 'e2e (2/4)', 'unit', 'test-build (api)', 'test-build (real)', 'visual', 'fast', 'hub', 'proof'].map(skipped), job('ci', 0.3, 0.5, 0.6)]
    const log = '2026-12-04T10:00:00.0000000Z pr covers: true (ready PR #7 from fleet/x into main has abc as its head; its own run is the whole suite on this commit)'
    const covered = summarizeRun(run(20, 'push', 'success'), jobs, log)
    expect(covered.kind).toBe('covered')
    expect(summarizeRun(run(21, 'push', 'success'), jobs, 'pr covers: false (no ready PR from fleet/x into main has abc as its head)').kind).toBe('docs')
    expect(summarizeRun(run(22, 'push', 'success'), jobs).kind).toBe('docs')
    const full = summarizeRun(run(23, 'push', 'success'), fullJobs())
    expect(scorecard([full, covered]).push).toMatchObject({ runs: 2, waitP50: full.wait })
  })
  test('a failed run names its first failed job and step, never ci', () => {
    const jobs = [job('unit', 0, 1, 9, 'failure', [{ name: 'npm ci', conclusion: 'success' }, { name: 'Run npm run test:unit', conclusion: 'failure' }]), job('test-build (api)', 0, 1, 12, 'failure'), job('ci', 12, 13, 13.1, 'failure')]
    expect(summarizeRun(run(6, 'merge_group', 'failure'), jobs).failedJob).toEqual({ id: 4, name: 'unit', step: 'Run npm run test:unit' })
  })
})

test('percentile is nearest rank', () => {
  expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3)
  expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9)
  expect(percentile([7], 90)).toBe(7)
  expect(percentile([], 50)).toBeUndefined()
})

describe('scorecard', () => {
  const runs = [
    summarizeRun(run(1, 'merge_group', 'success'), fullJobs(0)),
    summarizeRun(run(2, 'merge_group', 'success'), fullJobs(10)),
    summarizeRun(run(3, 'merge_group', 'failure'), fullJobs(0)),
    summarizeRun(run(4, 'pull_request', 'success'), fullJobs(0)),
    { id: 5, event: 'pull_request', conclusion: 'cancelled' },
  ]
  const card = scorecard(runs)
  test('by event: counts, cancelled share, green p50 over green full runs, failed groups', () => {
    expect(card.merge_group).toMatchObject({ runs: 3, success: 2, failure: 1, cancelled: 0, greenFullRuns: 2, greenP50: 15.2, failedGroupShare: 33.3, slowestJobMost: 'test-build (real) (3 of 3)', unitStepP50: 8 })
    expect(card.pull_request).toMatchObject({ runs: 2, cancelledShare: 50, failedGroupShare: undefined })
  })
  test('the markdown has a column per event', () => {
    const md = scorecardMarkdown(card, { since: '2026-11-29', until: '2026-12-05' })
    expect(md).toContain('| Measure | merge_group | pull_request |')
    expect(md).toContain('| Failed queue groups | 33.3% (1 of 3) | n/a |')
  })
})

describe('parseFailures', () => {
  // GitHub's logs carry a byte-order mark before the time at the start of a section.
  const prefix = (job, line) => `${job}\tUNKNOWN STEP\t\uFEFF2026-12-04T10:00:00.0000000Z ${line}`
  test('Playwright\'s numbered failures, each test once', () => {
    const log = [
      prefix('test-build (real)', '  ✘   12 [real-desktop] › e2e/real/team-request.spec.ts:8:1 › the second open (10.2s)'),
      prefix('test-build (real)', '  1) [real-desktop] › e2e/real/team-request.spec.ts:8:1 › the second open ───────'),
      prefix('test-build (real)', '  2) [real-desktop] › e2e/real/team-request.spec.ts:8:1 › the second open ───────'),
    ].join('\n')
    expect(parseFailures(log)).toEqual([{ id: '[real-desktop] e2e/real/team-request.spec.ts › the second open', project: 'real-desktop', file: 'e2e/real/team-request.spec.ts', title: 'the second open', runSeed: undefined, seed: undefined, path: undefined }])
  })
  test('Vitest FAIL lines with ANSI colours, the seed dropped from the id and taken from the failure', () => {
    const log = [
      prefix('unit', 'Property seed 424242 (replay: PROP_SEED=424242). Property budget: PR and merge-queue counts.'),
      prefix('contract', 'Property seed 7 (replay: PROP_SEED=7). Property budget: PR and merge-queue counts.'),
      prefix('unit', '\u001b[31m FAIL \u001b[39m |server| server/egress/mcp-writes.test.ts > writes > a clean value is allowed (with seed=-1783233599)'),
      prefix('unit', 'Error: Property failed after 90 tests'),
      prefix('unit', '{ seed: -1783233599, path: "89:0:0:0:84:84", endOnFailure: true }'),
      prefix('unit', ' FAIL  |node| src/ui/agent/follow-end.test.ts > follow-end > ends'),
      prefix('unit', ' FAIL  |server| server/egress/mcp-writes.test.ts > writes > a clean value is allowed (with seed=-1783233599)'),
    ].join('\n')
    expect(parseFailures(log)).toEqual([
      { id: '[server] server/egress/mcp-writes.test.ts › writes > a clean value is allowed', project: 'server', file: 'server/egress/mcp-writes.test.ts', title: 'writes > a clean value is allowed', runSeed: 424242, seed: -1783233599, path: '89:0:0:0:84:84' },
      { id: '[node] src/ui/agent/follow-end.test.ts › follow-end > ends', project: 'node', file: 'src/ui/agent/follow-end.test.ts', title: 'follow-end > ends', runSeed: 424242, seed: undefined, path: undefined },
    ])
  })
  test('Vitest\'s coloured project badge, as CI prints it, and an unhandled error\'s file', () => {
    const E = '^[' // as `gh run view --log-failed` prints ESC
    const log = [
      prefix('unit', `${E}[41m${E}[1m FAIL ${E}[22m${E}[49m ${E}[30m${E}[42m server ${E}[49m${E}[39m server/do/brand-agent/typed-links.test.ts${E}[2m > ${E}[22mlinks${E}[2m > ${E}[22mare drawn once`),
      prefix('unit', 'This error originated in "src/state/derive.first-day.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.'),
    ].join('\n')
    expect(parseFailures(log).map(f => f.id)).toEqual([
      '[server] server/do/brand-agent/typed-links.test.ts › links > are drawn once',
      '[] src/state/derive.first-day.test.ts › (an unhandled error)',
    ])
  })
  test('a log with no test named gives none', () => {
    expect(parseFailures(prefix('unit', 'npm ERR! code ECONNRESET'))).toEqual([])
  })
})

test('issueText: a test title never mentions anyone or breaks its code span', () => {
  const t = issueText('[api] e2e/api/x.spec.ts › @octocat and @org/team see `rows`')
  expect(t).toBe("[api] e2e/api/x.spec.ts › @\u200doctocat and @\u200dorg/team see 'rows'")
  expect(t).not.toMatch(/@[\w-]/)
  expect(t).not.toContain('`')
  expect(issueText('[node] a.test.ts › plain')).toBe('[node] a.test.ts › plain')
})

test('areaOf names the subsystem', () => {
  expect(areaOf('e2e/real/team-request.spec.ts')).toBe('e2e/real')
  expect(areaOf('server/questions/questions.property.test.ts')).toBe('server/questions')
  expect(areaOf('hub/codemode/isolates.test.ts')).toBe('hub')
  expect(areaOf('e2e/library.spec.ts')).toBe('e2e')
  expect(areaOf('weird/x.test.ts')).toBe('unknown')
})

describe('nextForPr', () => {
  const q = (id, pr, min, conclusion) => ({ id, head_branch: `gh-readonly-queue/main/pr-${pr}-abc`, created_at: at(min), conclusion })
  // The PR's own pull_request runs (the caller reads them by its head branch).
  const p = (min, sha) => ({ created_at: at(min), head_sha: sha })
  test('requeued unchanged and passed', () => {
    expect(nextForPr(q(1, 7, 10, 'failure'), [q(1, 7, 10, 'failure'), q(2, 7, 50, 'success')], [p(0, 'a'), p(30, 'a')]))
      .toEqual({ pr: 7, outcome: 'requeued unchanged and passed', passedRun: 2 })
  })
  test('changed before it passed', () => {
    expect(nextForPr(q(1, 7, 10, 'failure'), [q(2, 7, 50, 'success')], [p(0, 'a'), p(20, 'b')]).outcome).toBe('changed before it passed')
  })
  test('another PR\'s groups and pushes after the passing group don\'t count', () => {
    expect(nextForPr(q(1, 7, 10, 'failure'), [q(2, 8, 50, 'success'), q(3, 7, 60, 'success')], [p(0, 'a'), p(70, 'c')])).toEqual({ pr: 7, outcome: 'requeued unchanged and passed', passedRun: 3 })
  })
  test('not passed yet, no PR run before the group, and a branch that names no PR', () => {
    expect(nextForPr(q(1, 7, 10, 'failure'), [q(2, 7, 50, 'failure')], [p(0, 'a')]).outcome).toBe('not passed yet')
    expect(nextForPr(q(1, 7, 10, 'failure'), [q(2, 7, 50, 'success')], [p(20, 'b')]).outcome).toBe('unknown PR head')
    expect(nextForPr({ head_branch: 'main', created_at: at(0) }, [], []).outcome).toBe('unknown PR')
  })
})

test('the ledger markdown lists each group and the outcome counts', () => {
  const md = ledgerMarkdown([{ id: 9, url: 'https://x/9', pr: 7, failedJob: { name: 'unit', step: 'Run npm run test:unit' }, tests: [{ id: '[server] a.test.ts › p', runSeed: 5, seed: 3, path: '1:2' }], outcome: 'requeued unchanged and passed' }], { since: '2026-11-20', until: '2026-12-05' })
  expect(md).toContain('| [9](https://x/9) | #7 | unit (Run npm run test:unit) | `[server] a.test.ts › p` Run seed 5 (replay: prop_seed=5). Property seed 3, path "1:2" (derived from the run seed; not a prop_seed). | requeued unchanged and passed |')
  expect(md).toContain('Requeued unchanged and passed: 1. Changed before it passed: 0. Not passed yet: 0. Unknown PR head: 0.')
})

describe('shadow selection misses (CH-42)', () => {
  const all = { unit_node: true, unit_server: true, evals: true, runner_image: true, cross_engine: true }
  const fail = (project, file, title = 't') => ({ id: `[${project}] ${file} › ${title}`, project, file, title })

  test('a failure in a target the selection kept is no miss', () => {
    expect(shadowMisses(all, [{ name: 'unit' }], [fail('server', 'server/a.test.ts')])).toEqual({ misses: [], unclassified: false })
  })

  test('a failure in each skipped target is a miss, named by target', () => {
    const none = { unit_node: false, unit_server: false, evals: false, runner_image: false, cross_engine: false }
    const r = shadowMisses(none, [{ name: 'unit' }, { name: 'runner', step: 'The guards in the container' }, { name: 'e2e (2/4)' }], [
      fail('server', 'server/a.test.ts'), fail('node', 'evals/anytool/runner.test.ts'), fail('diagram-webkit', 'e2e/diagram-engines.spec.ts'), fail('desktop', 'e2e/today.spec.ts'),
    ])
    expect(r.misses.map(m => m.target)).toEqual(['unit_server', 'unit_node', 'evals', 'cross_engine', 'runner_image'])
    expect(r.misses.at(-1).what).toBe('runner (The guards in the container)')
    expect(r.unclassified).toBe(false)
  })

  test('a runner failure outside the image steps, or a desktop failure, is no miss', () => {
    const noImage = { ...all, runner_image: false, cross_engine: false }
    expect(shadowMisses(noImage, [{ name: 'runner', step: 'Run npm test' }, { name: 'e2e (1/4)' }], [fail('desktop', 'e2e/today.spec.ts')]).misses).toEqual([])
    expect(shadowMisses(noImage, [{ name: 'runner (image)', step: 'Run docker build -f Dockerfile -t inhouse-runner:ci ..' }], []).misses).toHaveLength(1)
  })

  test('a unit failure that names no test is unclassified when a unit project was skipped', () => {
    expect(shadowMisses({ ...all, unit_server: false }, [{ name: 'unit' }], [])).toEqual({ misses: [], unclassified: true })
    expect(shadowMisses({ ...all, unit_server: false }, [{ name: 'unit (3/4)' }], []).unclassified).toBe(true)
    expect(shadowMisses(all, [{ name: 'unit' }], []).unclassified).toBe(false)
  })

  test('only unit, runner and the e2e quarters are read', () => {
    expect(['unit', 'unit (2/4)', 'runner', 'runner (checks)', 'e2e (3/4)'].every(name => shadowRelevant({ name }))).toBe(true)
    expect(['hub', 'test-build (api)', 'fast', 'inventory'].some(name => shadowRelevant({ name }))).toBe(false)
  })

  test('the markdown counts the runs and lists each miss', () => {
    const md = shadowMarkdown({ read: 3, shadowed: 2, runsWithMisses: 1, misses: [{ run: 1, url: 'u', event: 'pull_request', target: 'evals', what: '[node] evals/x.test.ts › t' }], unclassified: [] })
    expect(md).toContain('### Shadow selection (CH-42): 1 misses')
    expect(md).toContain('With a shadow line: 2. Selected everything the failures needed: 1. With a miss: 1.')
    expect(md).toContain('| [1](u) | pull_request | evals | `[node] evals/x.test.ts › t` |')
  })
})

test('a job log is read with --allow-escape-sequences only where gh has the flag', () => {
  const base = ['api', 'repos/o/r/actions/jobs/7/logs']
  const newer = 'FLAGS\n      --allow-escape-sequences   Print terminal escape sequences in the response\n  -X, --method string'
  const older = 'FLAGS\n  -X, --method string         The HTTP method for the request'
  expect(jobLogArgs('o/r', 7, newer)).toEqual([...base, '--allow-escape-sequences'])
  expect(jobLogArgs('o/r', 7, older)).toEqual(base)
})

describe('staleHit: what the ledger no longer files', () => {
  // The 2026-12-12 case: the flaky-tests fleet closed a test's issue at 06:14, and the ledger's window still held its
  // hit of 12-05, so it opened the issue again; others named tests the fleet had deleted or renamed.
  const t = { id: '[desktop] e2e/live-scroll.spec.ts › at rest, a row grows', project: 'desktop', file: 'e2e/live-scroll.spec.ts', title: 'at rest, a row grows' }
  const mark = `<!-- flake-id: ${Buffer.from(t.id).toString('base64url')} -->`
  const closed = [{ body: `${mark}\nFlaky test`, closedAt: '2026-12-12T06:14:00Z' }]
  const found = { project: 'desktop', file: 'live-scroll.spec.ts', title: t.title, status: 'listed' }
  const fresh = { found, closed: [], commits: [] }

  test('a hit older than its issue\'s close is skipped; one after it is filed', () => {
    expect(staleHit(t, { created: '2026-12-05T10:00:00Z' }, { ...fresh, closed })).toBe('its issue was closed after this hit')
    expect(staleHit(t, { created: '2026-12-12T08:00:00Z' }, { ...fresh, closed })).toBeNull()
  })
  test('a hit for another test, or with no closed issue, is filed', () => {
    expect(staleHit({ ...t, id: '[desktop] e2e/other.spec.ts › x' }, { created: '2026-12-05T10:00:00Z' }, { ...fresh, closed })).toBeNull()
    expect(staleHit(t, { created: '2026-12-05T10:00:00Z' }, fresh)).toBeNull()
  })
  test('a test no longer on main is skipped', () => {
    expect(staleHit(t, { created: '2026-12-12T08:00:00Z' }, { ...fresh, found: undefined })).toBe('no such test on main now (deleted or renamed)')
  })
  // The 2026-12-15 and 12-16 hits: skill-references failed two groups, and a commit fixed the test on 12-17.
  test('a hit before a later commit to the test\'s file is skipped; the hit\'s own PR merging it is no fix', () => {
    const g = { created: '2026-12-16T00:26:20Z', pr: 2059 }
    const fix = { sha: '0fe22db53a9c', subject: 'test(e2e): wait for a skill\'s formatted instructions before the references tests measure (#2147)' }
    expect(staleHit(t, g, { ...fresh, commits: [fix] })).toBe(`its file changed on main after this hit (0fe22db53 ${fix.subject})`)
    expect(staleHit(t, g, { ...fresh, commits: [{ sha: 'abc', subject: 'test: a new flaky test (#2059)' }] })).toBeNull()
  })
})

describe('onMainNow: the failed test among the ids on main', () => {
  const onMain = [
    { project: 'desktop', file: 'skill-references.spec.ts', title: 'the keyboard alone opens, moves between and closes the sections', status: 'listed' },
    { project: 'runner/(default)', file: 'runner/test/run/lifecycle.test.ts', title: 'timeouts > a timeout landing mid-run', status: 'listed' },
    { project: 'node', file: 'src/ui/agent/follow-end.test.ts', title: 'follow-end > ends', status: 'listed' },
    { project: 'node', file: 'server/a.property.test.ts', title: 'holds for <uuid>', status: 'listed' },
  ]
  const fail = (project, file, title) => ({ id: `[${project}] ${file} › ${title}`, project, file, title })
  test('a Playwright path under e2e/, a runner path under runner/, a tag after the title, an unhandled error by its file', () => {
    expect(onMainNow(fail('desktop', 'e2e/skill-references.spec.ts', 'the keyboard alone opens, moves between and closes the sections'), onMain)).toBe(onMain[0])
    expect(onMainNow(fail('desktop', 'e2e/skill-references.spec.ts', 'the keyboard alone opens, moves between and closes the sections @remote'), onMain)).toBe(onMain[0])
    expect(onMainNow(fail('', 'test/run/lifecycle.test.ts', 'timeouts > a timeout landing mid-run'), onMain)).toBe(onMain[1])
    expect(onMainNow(fail('', 'src/ui/agent/follow-end.test.ts', '(an unhandled error)'), onMain)).toBe(onMain[2])
    expect(onMainNow(fail('server', 'server/a.property.test.ts', 'holds for 1b4e28ba-2fa1-11d2-883f-0016d3cca427'), onMain)).toBe(onMain[3])
  })
  test('a renamed title or a deleted file is not on main', () => {
    expect(onMainNow(fail('desktop', 'e2e/skill-references.spec.ts', 'the keyboard opens the sections'), onMain)).toBeUndefined()
    expect(onMainNow(fail('desktop', 'e2e/jobs-demo.spec.ts', 'competitor prices'), onMain)).toBeUndefined()
  })
  test('the file\'s repository path is the longer of the two', () => {
    expect(repoPath(fail('desktop', 'e2e/skill-references.spec.ts', 'x'), onMain[0])).toBe('app/e2e/skill-references.spec.ts')
    expect(repoPath(fail('', 'test/run/lifecycle.test.ts', 'x'), onMain[1])).toBe('app/runner/test/run/lifecycle.test.ts')
  })
})

// Seed 1988808077 found a real leak in the answer-links render, and the ledger filed it as a flake.
test('a failure with a property\'s seed files as a bug, with the run seed\'s replay; any other as a flake', () => {
  const leak = { id: 'x', project: 'node', file: 'src/screens/chat/answer-links.render.test.ts', title: 'across nodes', runSeed: 1988808077, seed: -12, path: '3:1' }
  expect(kindOf(leak)).toBe('bug')
  expect(replayText(leak)).toBe('Replay it: `cd app && PROP_SEED=1988808077 npx vitest run --project node src/screens/chat/answer-links.render.test.ts` (or targeted.yml with `kind=unit`, `prop_seed=1988808077`).')
  expect(replayText({ ...leak, project: '', runSeed: undefined })).toBe('Replay it: run the property with `{ seed: -12, path: "3:1" }` (fast-check\'s own seed and path: this suite prints no run seed).')
  expect(kindOf({ ...leak, seed: undefined, path: undefined })).toBe('flake')
})
