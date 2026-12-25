// An unhandled error names the test file that leaked it and fails the run. In the node project Vitest does both
// (it says which file was running), as long as the error lands while that file runs. In the server project (the Workers
// pool) a timer callback's throw was only printed by workerd and the run passed, so server/testing/timer-throws.ts
// fails the test running then. This holds both: each project runs its planted leak (build-support/leak-probe/,
// collected only with INHOUSE_LEAK_PROBE=1). Known gap: a rejection workerd reports from another context (a Durable
// Object, a subrequest) as "Uncaught (in promise)" is printed only; the full server run has some on purpose.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))
const VITEST = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
/**
 * The nested run's bound, inside this test's own timeout: a hang fails here, named, not as this test's timeout. A loaded
 * CI runner booting Vite, workerd and the migrations can take well over 20 s, so both are wide.
 */
const NESTED_MS = 150_000
const TEST_MS = 180_000

const probe = (project: 'node' | 'server') => {
  const r = spawnSync(process.execPath, [VITEST, 'run', '--project', project, 'build-support/leak-probe/'], {
    cwd: APP, encoding: 'utf8', timeout: NESTED_MS, killSignal: 'SIGKILL', env: { ...process.env, INHOUSE_LEAK_PROBE: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
  })
  const out = `${r.stdout}\n${r.stderr}`
  if (r.error || r.signal) throw new Error(`the nested ${project} run didn't finish inside ${NESTED_MS} ms (${r.signal ?? r.error?.message}):\n${out}`)
  return { status: r.status, out }
}

it('node: a planted leak names its file and fails the run, though every test in it passed', () => {
  const { status, out } = probe('node')
  expect(out).toContain('2 passed')
  expect(out).toContain('Error: planted leak')
  expect(out).toContain('This error originated in "build-support/leak-probe/leak.probe.ts" test file')
  expect(status, out).toBe(1)
}, TEST_MS)

it('server (Workers pool): a planted leak fails the test running when it lands, in its file, and the run', () => {
  const { status, out } = probe('server')
  expect(out).toContain('build-support/leak-probe/leak.workers-probe.ts > is still running when it throws')
  expect(out).toContain('a timer callback threw while this test file ran (1): Error: planted leak')
  // And a storage call nobody awaits that rejects, though the harness counts it (server/testing/in-flight.ts).
  expect(out).toContain('D1_ERROR: no such table: planted_rejection')
  expect(out).toContain('This error originated in "build-support/leak-probe/rejection.workers-probe.ts" test file')
  expect(out).toContain('1 failed | 2 passed')
  expect(status, out).toBe(1)
}, TEST_MS)
