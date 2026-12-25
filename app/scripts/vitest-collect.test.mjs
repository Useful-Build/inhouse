// scripts/vitest-collect.mjs on a real Vitest workspace (PR-7 round 1): what only exists at load time (an `.each` row, a
// test made in a loop, a skipIf/runIf test) is its own id, so dropping one `.each` row fails the inventory compare and
// names the row. A file that fails to load fails the collect.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { isTeardownOnly } from './vitest-collect.mjs'

const COLLECT = fileURLToPath(new URL('./vitest-collect.mjs', import.meta.url))
const INVENTORY = fileURLToPath(new URL('./test-inventory.mjs', import.meta.url))
const APP = fileURLToPath(new URL('..', import.meta.url))

// No imports in the fixture (its folder has no install): globals, and a config with no `vitest/config` import.
const testFile = rows => `
it.each(${JSON.stringify(rows)})('row %i', () => {})
for (const n of ['a', 'b']) it(\`loop \${n}\`, () => {})
it.skipIf(true)('skipped by skipIf', () => {})
describe.runIf(false)('off by runIf', () => { it('inside', () => {}) })
`

function workspace(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'vitest-collect-'))
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n')
  writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { globals: true, include: ['**/*.test.js'] } }\n")
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), text)
  }
  return dir
}

const collect = dir => spawnSync(process.execPath, [COLLECT, dir, path.join(dir, 'ids.json'), '--vitest', APP], { encoding: 'utf8' })

describe('vitest-collect', () => {
  test('expands .each rows and loops, lists skipIf/runIf tests with their skip, and a dropped row fails the compare', { timeout: 60_000 }, () => {
    const base = workspace({ 'a.test.js': testFile([1, 2, 3]) }), head = workspace({ 'a.test.js': testFile([1, 2]) })
    for (const dir of [base, head]) expect(collect(dir).status, dir).toBe(0)
    const ids = JSON.parse(readFileSync(path.join(base, 'ids.json'), 'utf8')).tests.map(t => [t.title, t.skip ?? null])
    expect(ids.sort()).toEqual([
      ['loop a', null], ['loop b', null],
      ['off by runIf > inside', 'skip'],
      ['row 1', null], ['row 2', null], ['row 3', null],
      ['skipped by skipIf', 'skip'],
    ])
    const r = spawnSync(process.execPath, [INVENTORY, 'removed', '--base', path.join(base, 'ids.json'), '--head', path.join(head, 'ids.json')], { encoding: 'utf8' })
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.stdout).toContain('a.test.js › row 3')
    expect(r.stdout).not.toContain('row 2')
    // The same rows on both sides pass.
    expect(() => execFileSync(process.execPath, [INVENTORY, 'removed', '--base', path.join(base, 'ids.json'), '--head', path.join(base, 'ids.json')])).not.toThrow()
  })

  test('a file that fails to load fails the collect and is named', { timeout: 60_000 }, () => {
    const dir = workspace({ 'a.test.js': testFile([1]), 'b.test.js': "throw new Error('broken at load')\n" })
    const r = collect(dir)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('b.test.js: broken at load')
  })

  test('a file that cannot load beside another is loaded again alone, and both are listed', { timeout: 60_000 }, () => {
    const once = "import './state.js'\nif (globalThis.seeded) throw new Error('seeded before')\nglobalThis.seeded = true\nit('row', () => {})\n"
    const dir = workspace({ 'state.js': '\n', 'a.test.js': once, 'b.test.js': once })
    writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { globals: true, maxWorkers: 1, include: ['**/*.test.js'] } }\n")
    const r = collect(dir)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('2 tests in 2 files, 2 loaded again on their own')
    expect(JSON.parse(readFileSync(path.join(dir, 'ids.json'), 'utf8')).tests.map(t => t.file).sort()).toEqual(['a.test.js', 'b.test.js'])
  })

  test('files that share a module registering tests as it loads each list them', { timeout: 60_000 }, () => {
    const cases = "it('one', () => {})\nit('two', () => {})\n"
    const dir = workspace({ 'cases.js': cases, 'a.test.js': "import './cases.js'\n", 'b.test.js': "import './cases.js'\n" })
    writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { globals: true, maxWorkers: 1, include: ['**/*.test.js'] } }\n")
    const r = collect(dir)
    expect(r.status, r.stderr).toBe(0)
    const ids = JSON.parse(readFileSync(path.join(dir, 'ids.json'), 'utf8')).tests.map(t => `${t.file} ${t.title}`)
    expect(ids.sort()).toEqual(['a.test.js one', 'a.test.js two', 'b.test.js one', 'b.test.js two'])
  })

  // Work a file starts as it loads, which throws while the file is still loading.
  const lateThrow = when => `if (${when}) Promise.resolve().then(() => { throw new TypeError('late work crashed') })\nawait new Promise(r => setTimeout(r, 100))\n`

  test('late work that crashes only on a shared graph loads every file on its own, with a warning', { timeout: 60_000 }, () => {
    const file = `${lateThrow('globalThis.loaded')}globalThis.loaded = true\nit('row', () => {})\n`
    const dir = workspace({ 'a.test.js': file, 'b.test.js': file })
    writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { globals: true, maxWorkers: 1, include: ['**/*.test.js'] } }\n")
    const r = collect(dir)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/::warning::Every test file is loaded on its own: an unhandled error .*late work crashed/)
    expect(r.stdout).toContain('2 tests in 2 files, 2 loaded again on their own')
  })

  test('late work that also crashes on a file\'s own graph still fails the collect', { timeout: 60_000 }, () => {
    const dir = workspace({ 'a.test.js': `${lateThrow('true')}it('row', () => {})\n` })
    const r = collect(dir)
    expect(r.stdout).toContain('::warning::Every test file is loaded on its own')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('late work crashed')
  })

  test('only an EnvironmentTeardownError counts as a lazy import that outlived its file', () => {
    expect(isTeardownOnly(Object.assign(new Error('x'), { name: 'EnvironmentTeardownError' }))).toBe(true)
    expect(isTeardownOnly(new Error('EnvironmentTeardownError'))).toBe(false)
    expect(isTeardownOnly(undefined)).toBe(false)
  })
})
