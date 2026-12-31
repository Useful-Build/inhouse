// targeted.yml's runner mode: its inputs, the command a slowed run is wrapped in, and what it reads from a run's report.
import { describe, expect, test } from 'vitest'
import { command, failedCell, parseInputs, readReport, vitestArgs } from './targeted-runner.mjs'

const base = { OUT_DIR: 'out' }

describe('parseInputs', () => {
  test('files, a grep, a repeat and a CPU share; no files is the whole suite at full speed, once', () => {
    expect(parseInputs({ ...base, FILES: ' app/runner/test/run/keep.test.ts  test/protocol/local.test.ts ', GREP: 'kept', REPEAT: '20', CPU: '25' }))
      .toEqual({ files: ['test/run/keep.test.ts', 'test/protocol/local.test.ts'], grep: 'kept', repeat: 20, cpu: 25, outDir: 'out' })
    expect(parseInputs(base)).toEqual({ files: [], grep: undefined, repeat: 1, cpu: 100, outDir: 'out' })
  })
  test.each([
    [{ FILES: 'src/server/app.ts' }, /under app\/runner\/test/],
    [{ FILES: 'test/../x.test.ts' }, /under app\/runner\/test/],
    [{ FILES: 'test/-t.test.ts' }, /under app\/runner\/test/],
    [{ FILES: Array.from({ length: 21 }, (_, i) => `test/${i}.test.ts`).join(' ') }, /at most 20/],
    [{ REPEAT: '21' }, /REPEAT must be 1 to 20/],
    [{ REPEAT: '0' }, /REPEAT must be 1 to 20/],
    [{ CPU: '30' }, /CPU must be one of/],
    [{ CPU: '100; rm' }, /CPU must be one of/],
    [{ OUT_DIR: '' }, /OUT_DIR/],
  ])('refuses %o', (bad, message) => {
    expect(() => parseInputs({ ...base, ...bad })).toThrow(message)
  })
})

describe('the command for one run', () => {
  const inputs = { files: ['test/run/keep.test.ts'], grep: 'a b', repeat: 1, outDir: 'out' }
  const on = { cpus: 4, uid: 1001, env: { PATH: '/bin', HOME: '/home/r', SECRET: 'x' }, node: '/n/node' }
  const vitest = ['/n/node', 'node_modules/vitest/vitest.mjs', 'run', '-t', 'a b', '--reporter=default', '--reporter=json', '--outputFile.json=o.json', 'test/run/keep.test.ts']

  test('at full speed it is Vitest alone, with the grep, both reporters and the files', () => {
    expect(vitestArgs(inputs, 'o.json')).toEqual(vitest.slice(2))
    expect(command({ ...inputs, cpu: 100 }, 'o.json', on)).toEqual(vitest)
  })
  test('slowed, it runs under a quota of that share of every CPU, as the same user, with only the named environment and the unslowed machine\'s workers', () => {
    expect(command({ ...inputs, cpu: 25 }, 'o.json', on))
      .toEqual(['sudo', 'systemd-run', '--scope', '--quiet', '-p', 'CPUQuota=100%', '--', 'sudo', '-u', '#1001', '--', 'env', 'PATH=/bin', 'HOME=/home/r', ...vitest, '--maxWorkers=3'])
    const two = command({ ...inputs, cpu: 12 }, 'o.json', { ...on, cpus: 2 })
    expect([two[5], two.at(-1)]).toEqual(['CPUQuota=24%', '--maxWorkers=1'])
  })
})

test('a report gives the tests that ran, the failed ones by file and title, a named file that ran none, and the three slowest', () => {
  const file = (name, tests) => ({ name: `${process.cwd()}/${name}`, assertionResults: tests.map(([fullName, status, duration]) => ({ fullName, status, duration })) })
  const report = { testResults: [file('test/a.test.ts', [['a one', 'passed', 40], ['a two', 'failed', 5001], ['a three', 'skipped', 0]]), file('test/b.test.ts', [['b one', 'pending', 0]]), file('test/c.test.ts', [['c one', 'passed', 900.4], ['c two', 'passed', 7]])] }
  expect(readReport(report, ['test/a.test.ts', 'test/b.test.ts'])).toEqual({
    tests: 4,
    failed: ['test/a.test.ts › a two'],
    empty: ['test/b.test.ts'],
    slowest: [{ ms: 5001, name: 'a two' }, { ms: 900, name: 'c one' }, { ms: 40, name: 'a one' }],
  })
})

test('a failed run names its failed tests and empty files; one with neither points at the log, and a passed run says nothing', () => {
  const read = { tests: 3, failed: ['test/a.test.ts › a fails'], empty: ['test/b.test.ts'], slowest: [] }
  expect(failedCell({ ok: false, read })).toBe('test/a.test.ts › a fails<br>ran nothing in test/b.test.ts')
  expect(failedCell({ ok: false, read: { ...read, failed: [], empty: [] } })).toBe('no test failed: the error is in the log')
  expect(failedCell({ ok: false, read: null })).toBe('no test failed: the error is in the log')
  expect(failedCell({ ok: true, read: { ...read, failed: [], empty: [] } })).toBe('')
})
