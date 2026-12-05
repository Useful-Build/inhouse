// targeted.yml's unit mode, its inputs (CH-06). The loop itself was proven on real files: a planted failure, a missing
// file and a grep that matches nothing each fail every run.
import { describe, expect, test } from 'vitest'
import { parseInputs, parseSwitches, requiredSelectors, vitestArgs } from './targeted-unit.mjs'

const base = { PROJECT: 'server', FILES: 'server/a.test.ts', OUT_DIR: 'out' }

describe('parseInputs', () => {
  test('a file list, a repeat, runs and a seed', () => {
    expect(parseInputs({ ...base, FILES: ' app/server/a.test.ts  scripts/b.test.mjs ', REPEAT: '20', VITE_PROP_RUNS: '1000', PROP_SEED: '-1779700337', GREP: 'Q1' }))
      .toEqual({ project: 'server', files: ['server/a.test.ts', 'scripts/b.test.mjs'], grep: 'Q1', repeat: 20, outDir: 'out', switches: {} })
  })
  test.each([
    [{ PROJECT: 'desktop' }, /PROJECT must be node, server or all/],
    [{ PROJECT: 'all' }, /no FILES/],
    [{ PROJECT: 'all', FILES: '', GREP: 'x' }, /no GREP/],
    [{ SWITCHES: 'workers=9' }, /needs a value/],
    [{ FILES: '' }, /1 to 20 test files/],
    [{ FILES: Array.from({ length: 21 }, (_, i) => `s/${i}.test.ts`).join(' ') }, /1 to 20 test files/],
    [{ FILES: 'server/../x.test.ts' }, /under app/],
    [{ FILES: 'server/a.spec.ts' }, /under app/],
    [{ FILES: '-t.test.ts' }, /under app/],
    [{ REPEAT: '21' }, /REPEAT must be 1 to 20/],
    [{ REPEAT: '0' }, /REPEAT must be 1 to 20/],
    [{ VITE_PROP_RUNS: '0' }, /VITE_PROP_RUNS/],
    [{ PROP_SEED: '1e3' }, /PROP_SEED/],
    [{ OUT_DIR: '' }, /OUT_DIR/],
  ])('refuses %o', (bad, message) => {
    expect(() => parseInputs({ ...base, ...bad })).toThrow(message)
  })
})

const REPORTERS = ['--reporter=default', '--reporter=./scripts/test-inventory-vitest-reporter.mjs', '--reporter=./scripts/unit-metrics-vitest-reporter.mjs']

test('the Vitest command names the project, the grep, the three reporters and the files', () => {
  expect(vitestArgs({ project: 'node', files: ['a.test.ts'], grep: 'x y' }))
    .toEqual(['vitest', 'run', '--project=node', '-t', 'x y', ...REPORTERS, 'a.test.ts'])
})

describe('the whole suite and the A/B switches (CH-46)', () => {
  test('PROJECT=all runs every project, no file filter, and each project must run tests', () => {
    const inputs = parseInputs({ PROJECT: 'all', OUT_DIR: 'out', REPEAT: '5', SWITCHES: 'workers=3' })
    expect(inputs).toEqual({ project: 'all', files: [], grep: undefined, repeat: 5, outDir: 'out', switches: { UNIT_MAX_WORKERS: '3' } })
    expect(vitestArgs(inputs)).toEqual(['vitest', 'run', ...REPORTERS])
    expect(requiredSelectors(inputs)).toEqual(['node', 'server'])
    expect(requiredSelectors({ ...inputs, switches: { UNIT_SERVER_PURE: '1' } })).toEqual(['node', 'server', 'server-pure'])
  })

  test('each switch maps to the variable vitest.config.ts reads, and nothing is on by default', () => {
    expect(parseSwitches()).toEqual({})
    expect(parseSwitches(' workers=4  node_no_isolate deps_optimizer=fast-check,zod server_pure ')).toEqual({
      UNIT_MAX_WORKERS: '4', UNIT_NODE_NO_ISOLATE: '1', UNIT_DEPS_OPTIMIZER: 'fast-check,zod', UNIT_SERVER_PURE: '1',
    })
  })

  test.each([
    ['isolate', /unknown switch/], ['workers', /needs a value/], ['workers=1', /needs a value/], ['workers=3=4', /unknown switch/],
    ['server_pure=1', /takes no value/], ['deps_optimizer=Bad Name', /unknown switch|needs a value/], ['deps_optimizer=a,,b', /needs a value/],
    ['workers=2 workers=3', /given twice/],
  ])('refuses %s', (text, message) => {
    expect(() => parseSwitches(text)).toThrow(message)
  })

  test('a server file run with server_pure runs both server projects', () => {
    expect(vitestArgs({ project: 'server', files: ['server/a.test.ts'], switches: { UNIT_SERVER_PURE: '1' } }))
      .toEqual(['vitest', 'run', '--project=server', '--project=server-pure', ...REPORTERS, 'server/a.test.ts'])
  })
})
