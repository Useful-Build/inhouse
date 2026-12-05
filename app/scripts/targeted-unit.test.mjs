// targeted.yml's unit mode, its inputs (CH-06). The loop itself was proven on real files: a planted failure, a missing
// file and a grep that matches nothing each fail every run.
import { describe, expect, test } from 'vitest'
import { parseInputs, vitestArgs } from './targeted-unit.mjs'

const base = { PROJECT: 'server', FILES: 'server/a.test.ts', OUT_DIR: 'out' }

describe('parseInputs', () => {
  test('a file list, a repeat, runs and a seed', () => {
    expect(parseInputs({ ...base, FILES: ' app/server/a.test.ts  scripts/b.test.mjs ', REPEAT: '20', VITE_PROP_RUNS: '1000', PROP_SEED: '-1779700337', GREP: 'Q1' }))
      .toEqual({ project: 'server', files: ['server/a.test.ts', 'scripts/b.test.mjs'], grep: 'Q1', repeat: 20, outDir: 'out' })
  })
  test.each([
    [{ PROJECT: 'desktop' }, /PROJECT must be node or server/],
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

test('the Vitest command names the project, the grep, both reporters and the files', () => {
  expect(vitestArgs({ project: 'node', files: ['a.test.ts'], grep: 'x y' }))
    .toEqual(['vitest', 'run', '--project=node', '-t', 'x y', '--reporter=default', '--reporter=./scripts/test-inventory-vitest-reporter.mjs', 'a.test.ts'])
})
