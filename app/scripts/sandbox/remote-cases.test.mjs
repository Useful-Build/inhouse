// remote-cases.mjs (CH-50). Ways the sandbox run could stay green while a remote case didn't run, written down first:
//  1. a file with two remote cases loses one (a new skip, a broken gate) and the other keeps the file green;
//  2. a file's remote cases vanish from the report altogether (renamed, filtered, the tag dropped at runtime);
//  3. a new remote-only test joins the grep's set but not the tag's, or the other way round, or an untagged gated test
//     sits in a file that already tags another;
//  4. nothing ran at all, or a file asked for ran nothing (the current guard, kept until parity);
//  5. an edit to chat-kit.ts or to the tags makes a current head look old, and the tag guard switches off with a warning;
//  6. the script's gate drifts from the workflow's AGENT_GATE.
// The fixtures are Playwright JSON reports cut to the fields the check reads; the real source scan runs on this tree.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'
import { GATE_IN_SOURCE, checkRemote, scanSource, testsOf, untaggedGates } from './remote-cases.mjs'

const APP = fileURLToPath(new URL('../..', import.meta.url))
const WORKFLOW = parse(readFileSync(new URL('../../../.github/workflows/sandbox-test-deploy.yml', import.meta.url), 'utf8'))
const specsStep = WORKFLOW.jobs['pr-code'].steps.find(s => s.name === 'Specs against the deployment')

const t = (status, reason) => ({ projectName: 'api', status, annotations: reason ? [{ type: 'skip', description: reason }] : [], results: [] })
const spec = (file, title, tags, ...tests) => ({ file, title, tags, tests })
const report = (...specs) => {
  const tests = specs.flatMap(s => s.tests)
  const n = st => tests.filter(x => x.status === st).length
  return { stats: { expected: n('expected'), unexpected: n('unexpected'), flaky: n('flaky'), skipped: n('skipped') }, suites: [{ title: 'api/jobs.spec.ts', specs }] }
}
const A = 'e2e/api/jobs.spec.ts'
const base = { chosen: [A], perFile: true, containers: true, agentSkip: [], gated: [A], tagged: [A] }

describe('remote-cases.mjs', () => {
  test('both remote cases ran: green, and the executed ids and skip reasons are listed', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'two', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'local only', [], t('skipped', 'runs in the local build only')))
    const { errors, lines } = checkRemote({ ...base, report: r })
    expect(errors).toEqual([])
    expect(lines).toContain('2 of 2 @remote tests ran; 0 untagged tests ran')
    expect(lines).toContain('- api › api/jobs.spec.ts › one @remote')
    expect(lines).toContain('- runs in the local build only (1)')
  })

  // The negative fixture (failure 1): the current guard alone stays green, the tag guard turns the run red.
  test('a file that loses one of its two remote cases turns the run red, naming the case and its skip reason', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'two', ['remote'], t('skipped', 'needs a fixture this deployment lacks')))
    expect(checkRemote({ ...base, report: r, containers: false }).errors).toEqual([])
    expect(checkRemote({ ...base, report: r }).errors).toEqual(['api › api/jobs.spec.ts › two: tagged @remote, but it skipped on the deployment (needs a fixture this deployment lacks)'])
  })

  test('a file whose source tags remote cases but whose report has none is red (failure 2)', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', [], t('expected')))
    expect(checkRemote({ ...base, report: r }).errors).toEqual([`${A}: its source tags a test @remote, but no @remote test is in the report (a remote case went missing)`])
  })

  test('the grep and the tag must find the same files (failure 3)', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')))
    expect(checkRemote({ ...base, report: r, gated: [A, 'e2e/api/new.spec.ts'] }).errors).toEqual(['e2e/api/new.spec.ts: the deployment gate grep finds it, but no test in it is tagged @remote (tag each test that runs only on the deployment)'])
    expect(checkRemote({ ...base, report: r, tagged: [A, 'e2e/api/new.spec.ts'] }).errors).toEqual([`e2e/api/new.spec.ts: it tags a test @remote, but the deployment gate grep doesn't find it (gate it with needsContainer() or test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...))`])
  })

  test('the current guard stays: nothing ran, or a file asked for ran nothing (failure 4)', () => {
    const none = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('skipped', 'x')))
    expect(checkRemote({ ...base, report: none }).errors).toEqual(expect.arrayContaining(['no test ran (all skipped or none matched)', `${A}: no test ran (1 listed, all skipped)`]))
    expect(checkRemote({ ...base, report: none, containers: false, perFile: false }).errors).toEqual(['no test ran (all skipped or none matched)'])
  })

  test('AGENT_SKIP files and runs without containers are left out of the tag guard', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('skipped', 'writeSql skips on a deployed build')), spec('api/jobs.spec.ts', 'local', [], t('expected')))
    expect(checkRemote({ ...base, report: r, agentSkip: [A] }).errors).toEqual([])
    expect(checkRemote({ ...base, report: r, containers: false }).errors).toEqual([])
  })

  test('tags read from a report with or without their @, from nested describes, with runtime skip reasons', () => {
    const r = { suites: [{ title: 'api/jobs.spec.ts', specs: [], suites: [{ title: 'a block', specs: [spec('api/jobs.spec.ts', 'case', ['@remote'], { projectName: 'api', status: 'skipped', annotations: [], results: [{ annotations: [{ type: 'skip', description: 'later' }] }] })] }] }] }
    expect(testsOf(r)).toEqual([{ id: 'api › api/jobs.spec.ts › a block › case', file: 'api/jobs.spec.ts', project: 'api', status: 'skipped', tags: ['@remote'], reasons: ['later'] }])
  })

  test('a head from before the tags (no tag, no chat-kit check) gets the current guard alone, with a warning', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', [], t('expected')), spec('api/jobs.spec.ts', 'two', [], t('skipped', 'x')))
    const out = checkRemote({ ...base, report: r, tagged: [], marker: false })
    expect(out.errors).toEqual([])
    expect(out.warnings).toEqual(['this head predates the @remote tags (no spec tags one and its e2e/api/chat-kit.ts doesn\'t require one), so only the current guard ran: merge main for the tag guard and the parity check'])
    expect(checkRemote({ ...base, report: report(spec('api/jobs.spec.ts', 'one', [], t('skipped', 'x'))), tagged: [], marker: false }).errors).toEqual(expect.arrayContaining([`${A}: no test ran (1 listed, all skipped)`]))
  })

  // Failure 5: any tag, or the check, means the head has the change; one without the other is an error, not a fallback.
  test('tags without chat-kit\'s check, or the check without tags, is an error and keeps the tag guard on', () => {
    const r = report(spec('api/jobs.spec.ts', 'one', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'two', ['remote'], t('skipped', 'x')))
    const noMarker = checkRemote({ ...base, report: r, marker: false })
    expect(noMarker.warnings).toEqual([])
    expect(noMarker.errors).toEqual([
      "specs tag tests @remote, but e2e/api/chat-kit.ts no longer shows needsContainer() requiring the tag (includes('@remote')): keep that check, or update MARKER in app/scripts/sandbox/remote-cases.mjs with it",
      'api › api/jobs.spec.ts › two: tagged @remote, but it skipped on the deployment (x)',
    ])
    const noTags = checkRemote({ ...base, report: report(spec('api/jobs.spec.ts', 'one', [], t('expected'))), tagged: [], marker: true })
    expect(noTags.warnings).toEqual([])
    expect(noTags.errors).toEqual(expect.arrayContaining(['e2e/api/chat-kit.ts requires @remote, but no api or real spec tags a test @remote (a tag went missing)']))
  })

  // Failure 3, per test: the negative fixture is an untagged gated test in a file that already tags another.
  test('an untagged gated test in a file that already tags one turns the run red', () => {
    const src = [
      "test('tagged', { tag: '@remote' }, async ({ request }) => {",
      '  needsContainer()',
      '})',
      '',
      "test('local and remote', async ({ request }) => {",
      '  expect(1).toBe(1)',
      '})',
      '',
      "test('a new remote case, untagged', async ({ request }) => {",
      '  // the 50 MiB body only fails on the deployment',
      "  test.skip(!process.env.E2E_TEST_BUILD_REMOTE, 'remote only')",
      '})',
    ].join('\n')
    const untagged = untaggedGates(src, A)
    expect(untagged).toEqual([`${A}:11: test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...) gates the test at line 9, but it isn't tagged @remote: give it, or its describe, { tag: '@remote' }`])
    const r = report(spec('api/jobs.spec.ts', 'tagged', ['remote'], t('expected')), spec('api/jobs.spec.ts', 'a new remote case, untagged', [], t('expected')))
    // File-level parity alone is green (the file is gated and tagged); the per-test check is not.
    expect(checkRemote({ ...base, report: r }).errors).toEqual([])
    expect(checkRemote({ ...base, report: r, untagged }).errors).toEqual(untagged)
    expect(untaggedGates(src.replace("untagged', async", "untagged', { tag: '@remote' }, async"), A)).toEqual([])
  })

  test('per-test: a describe\'s tag covers its tests and hooks; loops, multi-line headers and comments are read right', () => {
    const ok = [
      "test.describe('in a chat', { tag: '@remote' }, () => {",
      '  test.beforeAll(async () => {',
      '    needsContainer()',
      '  })',
      "  test('one', async () => {",
      "    test.skip(!process.env.E2E_TEST_BUILD_REMOTE, 'x')",
      '  })',
      '})',
      "for (const a of ['stop', 'interrupt']) {",
      '  test(`${a} on a live turn`,',
      "    { tag: '@remote' },",
      '    async () => {',
      '      await test.step(\'step\', async () => {',
      '        needsContainer()',
      '      })',
      '    })',
      '}',
      '// needsContainer() in a comment is no gate',
      'async function helper() {',
      '  needsContainer()',
      '}',
    ].join('\n')
    expect(untaggedGates(ok, A)).toEqual([])
    const hook = ["test.describe('in a chat', () => {", '  test.beforeAll(async () => {', '    needsContainer()', '  })', '})'].join('\n')
    expect(untaggedGates(hook, A)).toEqual([`${A}:3: needsContainer() in the hook at line 2 gates every test in its block, so its describe must be tagged @remote`])
    const top = ["test.skip(!process.env.E2E_TEST_BUILD_REMOTE, 'x')", "test('a', { tag: '@remote' }, async () => {})", "test('b', async () => {})"].join('\n')
    expect(untaggedGates(top, A)).toEqual([`${A}:1: test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...) at the top of the file gates every test, but the test at line 3 isn't tagged @remote`])
    const helper = ['async function seed() {', "  test.skip(!process.env.E2E_TEST_BUILD_REMOTE, 'x')", '}'].join('\n')
    expect(untaggedGates(helper, A)).toEqual([`${A}:2: test.skip(!process.env.E2E_TEST_BUILD_REMOTE, ...) sits outside any test, so no tag can be checked for it: move it into the test, or call needsContainer()`])
  })

  // Failure 6: the gate this script reads gates by is the workflow's, and the workflow hands over the grep's own list.
  test('the workflow passes the grep\'s file list, and the script\'s gate is AGENT_GATE', () => {
    expect(GATE_IN_SOURCE.source).toBe(specsStep.env.AGENT_GATE)
    expect(specsStep.run).toContain('--gated "$gated"')
    expect(specsStep.run).not.toMatch(/--gate\s/)
  })

  // Sonnet's review of #960: main's scripts sit in the workspace the PR's code runs in, so a spec could rewrite the
  // verdict. Their hash is taken before any PR code runs, and every step that runs one checks it first.
  test('pr-code checks main\'s scripts against their hash, taken before any PR code, before each use', () => {
    const steps = WORKFLOW.jobs['pr-code'].steps
    const checkout = steps.findIndex(st => st.with?.path === 'main-scripts')
    expect(steps[checkout].with).toEqual({ path: 'main-scripts', 'persist-credentials': false, 'sparse-checkout': 'app/scripts/sandbox' })
    expect(steps[checkout + 1]).toMatchObject({ id: 'main-scripts', name: 'Hash main\'s scripts' })
    const hash = /find main-scripts\/app\/scripts\/sandbox -type f -print0 \| LC_ALL=C sort -z \| xargs -0 sha256sum \| sha256sum \| cut -d' ' -f1/
    expect(steps[checkout + 1].run).toMatch(hash)
    // Nothing of the PR's runs before the hash: the PR checkout, then only the key pair and its upload.
    const firstPrCode = steps.findIndex(st => /npm |npx /.test(st.run ?? ''))
    expect(firstPrCode).toBeGreaterThan(checkout + 1)
    const users = steps.filter(st => (st.run ?? '').includes('main-scripts/app/scripts/sandbox/'))
    expect(users.map(st => st.name)).toEqual(['Warm the runners (release service, the test issuer\'s key)', 'Specs against the deployment', 'Step times'])
    for (const st of users) {
      expect(st.env.MAIN_SCRIPTS_SHA).toBe('${{ steps.main-scripts.outputs.sha }}')
      const check = st.run.search(/= "\$MAIN_SCRIPTS_SHA" \] \\\n\s+\|\| \{ echo "::error::main's scripts in main-scripts\/ changed after their checkout/)
      expect(check, st.name).toBeGreaterThan(-1)
      expect(st.run.slice(0, check)).toMatch(hash)
      expect(check).toBeLessThan(st.run.indexOf('node "$GITHUB_WORKSPACE/main-scripts/'))
    }
  })

  // This tree is at parity: every file the gate grep finds tags its remote tests, each gated test is tagged, and no
  // other file tags one.
  test('this tree: the grep and the tag find the same spec files, and every gate is tagged', () => {
    const gated = ['e2e/api', 'e2e/real'].flatMap(dir =>
      readdirSync(join(APP, dir), { recursive: true }).map(String).filter(n => n.endsWith('.spec.ts')).map(n => `${dir}/${n}`),
    ).filter(f => GATE_IN_SOURCE.test(readFileSync(join(APP, f), 'utf8'))).sort()
    const { tagged, marker, untagged } = scanSource(APP, gated)
    expect(marker).toBe(true)
    expect(gated.length).toBeGreaterThan(15)
    expect(tagged).toEqual(gated)
    expect(untagged).toEqual([])
  })
})
