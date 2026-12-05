// CH-25: an unhandled error names the test file that leaked it and fails the run. Vitest does both (it says which file
// was running), as long as the error lands while that file runs; this holds it there, so a change to the pool or its
// isolation that drops either shows here. It runs this config's node project on a planted leak
// (build-support/leak-probe/), collected only with INHOUSE_LEAK_PROBE=1.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))
const VITEST = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))

it('a planted leak names its file and fails the run, though every test in it passed', () => {
  const r = spawnSync(process.execPath, [VITEST, 'run', '--project', 'node', 'build-support/leak-probe/'], {
    cwd: APP, encoding: 'utf8', env: { ...process.env, INHOUSE_LEAK_PROBE: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
  })
  const out = `${r.stdout}\n${r.stderr}`
  expect(out).toContain('2 passed')
  expect(out).toContain('Error: planted leak')
  expect(out).toContain('This error originated in "build-support/leak-probe/leak.probe.ts" test file')
  expect(r.status, out).toBe(1)
})
