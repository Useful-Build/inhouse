// The planted-fault check: every fault still plants what it says, where it says, and the script reads a run's
// report the way fast-check and Vitest write it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PLANTED_FAULTS } from '../server/testing/planted-fault-list.ts'
import { baselineProblems, FILES, parseInputs, PROPERTY_TIERS, readReached, readReport, summarize, summaryLines, tierOf } from './planted-faults.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
/** server/'s product source: no tests, nothing under a testing/ folder. */
function productSource() {
  const out = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name)
      if (statSync(p).isDirectory()) { if (name !== 'testing' && name !== 'node_modules') walk(p) }
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.d.ts')) out.push(p)
    }
  }
  walk(path.join(APP, 'server'))
  return out.map(p => ({ file: path.relative(APP, p), text: readFileSync(p, 'utf8') }))
}

describe('the planted faults (CH-30)', () => {
  const source = productSource()

  it('lists 10 to 15 faults, each with its own id', () => {
    expect(PLANTED_FAULTS.length).toBeGreaterThanOrEqual(10)
    expect(PLANTED_FAULTS.length).toBeLessThanOrEqual(15)
    expect(new Set(PLANTED_FAULTS.map(f => f.id)).size).toBe(PLANTED_FAULTS.length)
  })

  it.each(PLANTED_FAULTS.map(f => [f.id, f]))('%s: its text is in the files it names, `sites` times, and nowhere else in server/', (_id, f) => {
    const hits = source.flatMap(s => Array.from({ length: s.text.split(f.find).length - 1 }, () => s.file))
    expect(hits.length, `${f.find} in ${hits.join(', ')}`).toBe(f.sites)
    expect([...new Set(hits)].sort()).toEqual([...f.files].sort())
  })

  it.each(PLANTED_FAULTS.map(f => [f.id, f]))('%s: changes the statement and keeps its parameters', (_id, f) => {
    expect(f.replace).not.toBe(f.find)
    expect(f.replace.split('?').length).toBe(f.find.split('?').length)
  })

  it('names a tier for every property in the files it runs', () => {
    for (const [, tier] of PROPERTY_TIERS) expect(tier).toMatch(/^(write-safety|outbox|batch)/)
    expect(tierOf('the outbox under random sequences (P1 to P7) holds every invariant on the send path: claims')).toBe('outbox.send-path')
    expect(tierOf('a fixed example')).toBeNull()
    for (const f of FILES) expect(statSync(path.join(APP, f)).isFile(), f).toBe(true)
  })

  it('reads its inputs and refuses what it can\'t', () => {
    expect(parseInputs({ OUT_DIR: 'x', SEED_LIST: '1 -2' })).toEqual({ faults: PLANTED_FAULTS.map(f => f.id), seeds: ['1', '-2'], outDir: 'x' })
    expect(parseInputs({ OUT_DIR: 'x', SEEDS: '3', FAULTS: 'skip-ceiling-off' }).seeds).toHaveLength(3)
    expect(() => parseInputs({ OUT_DIR: 'x', FAULTS: 'nope' })).toThrow(/no fault/)
    expect(() => parseInputs({ OUT_DIR: 'x', SEEDS: '11' })).toThrow(/SEEDS/)
    expect(() => parseInputs({ OUT_DIR: 'x', SEEDS: '1', SEED_LIST: '1' })).toThrow(/not both/)
    expect(() => parseInputs({})).toThrow(/OUT_DIR/)
    const groups = [1, 2, 3].map(k => parseInputs({ OUT_DIR: 'x', SEEDS: '1', FAULT_GROUP: `${k}/3` }).faults)
    expect(groups.flat().sort()).toEqual(PLANTED_FAULTS.map(f => f.id).sort())
    expect(groups[0][0]).toBe(PLANTED_FAULTS[0].id)
    expect(() => parseInputs({ OUT_DIR: 'x', FAULT_GROUP: '4/3' })).toThrow(/FAULT_GROUP/)
    expect(() => parseInputs({ OUT_DIR: 'x', FAULT_GROUP: '1/3', FAULTS: 'skip-ceiling-off' })).toThrow(/not both/)
  })

  it('reads each file\'s count of changed statements, and refuses one from another fault', () => {
    const out = `x\nPLANTED_FAULT skip-ceiling-off changed 12 statements in /a/app/${FILES[0]}\nPLANTED_FAULT skip-ceiling-off changed 0 statements in /a/app/${FILES[2]}\n`
    expect(readReached(out, 'skip-ceiling-off')).toEqual({ [FILES[0]]: 12, [FILES[2]]: 0 })
    expect(() => readReached(out, 'skip-epoch')).toThrow(/printed/)
  })

  it('reads a property\'s runs to catch (its oracle failing only), a fixed test\'s catch, a crash, a timeout and a file that broke outside its tests', () => {
    const report = {
      testResults: [
        {
          name: path.join(process.cwd(), FILES[1]), status: 'failed', assertionResults: [
            { fullName: 'P holds every invariant over every kind of step', status: 'failed', failureMessages: ['Error: Property failed after 7 tests\n{ seed: 1, path: "6", endOnFailure: true }\nCounterexample: [1]\nShrunk 0 time(s)\nGot AssertionError: expected [ \'P3: sending -> approved\' ] to deeply equal []'] },
            { fullName: 'P returned false', status: 'failed', failureMessages: ['Error: Property failed after 3 tests\n{ seed: 1 }\nCounterexample: [1]\nShrunk 0 time(s)\nGot error: Property failed by returning false'] },
            { fullName: 'P crashed', status: 'failed', failureMessages: ['Error: Property failed after 2 tests\n{ seed: 1 }\nCounterexample: [1]\nShrunk 0 time(s)\nGot TypeError: cannot read properties of undefined (reading \'AssertionError\')'] },
            { fullName: 'P no error', status: 'failed', failureMessages: ['Error: Property failed after 2 tests\n{ seed: 1 }\nCounterexample: [1]'] },
            { fullName: 'P fixed examples', status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2'] },
            { fullName: 'P slow', status: 'failed', failureMessages: ['Error: Test timed out in 25000ms.'] },
            { fullName: 'P fine', status: 'passed', failureMessages: [] },
            { fullName: 'P bad sql', status: 'failed', failureMessages: ['Error: Property failed after 1 tests\n{ seed: 1 }\nGot error: D1_ERROR: near "OR": syntax error: SQLITE_ERROR'] },
            { fullName: 'P bad sql fixed', status: 'failed', failureMessages: ['Error: D1_ERROR: no such column: x'] },
            { fullName: 'P threw', status: 'failed', failureMessages: ['TypeError: cannot read properties of undefined'] },
          ],
        },
        { name: path.join(process.cwd(), FILES[2]), status: 'failed', message: 'afterAll failed\nmore', assertionResults: [{ fullName: 'B ok', status: 'passed' }] },
      ],
    }
    const r = readReport(report)
    expect(r.caught).toEqual([
      { file: FILES[1], title: 'P holds every invariant over every kind of step', runs: 7 },
      { file: FILES[1], title: 'P returned false', runs: 3 },
      { file: FILES[1], title: 'P fixed examples', runs: null },
    ])
    expect(r.broken).toEqual([
      `${FILES[1]}: P crashed: the property crashed: TypeError: cannot read properties of undefined (reading 'AssertionError')`,
      `${FILES[1]}: P no error: the property crashed: (no error in the message)`,
      `${FILES[1]}: P slow: timed out`,
      `${FILES[1]}: P bad sql: the planted SQL failed: D1_ERROR`,
      `${FILES[1]}: P bad sql fixed: the planted SQL failed: D1_ERROR`,
      `${FILES[1]}: P threw: failed with no check failing: TypeError: cannot read properties of undefined`,
      `${FILES[2]}: the file failed outside its tests: afterAll failed`,
    ])
  })

  it('a baseline counts only when it passes whole: any failure, or a red exit with none listed, stops the check', () => {
    const green = { testResults: [{ name: path.join(process.cwd(), FILES[0]), status: 'passed', assertionResults: [{ fullName: 'ok', status: 'passed' }] }] }
    expect(baselineProblems(0, green)).toEqual([])
    expect(baselineProblems(1, green)).toEqual(['Vitest exited 1'])
    const red = { testResults: [{ name: path.join(process.cwd(), FILES[0]), status: 'failed', assertionResults: [{ fullName: 'W fixed', status: 'failed', failureMessages: ['AssertionError: expected [ \'x\' ] to deeply equal []'] }] }] }
    expect(baselineProblems(1, red)).toEqual([`${FILES[0]}: W fixed`])
  })

  it('a fault caught on every seed passes; the worst seed is its runs to catch; a property under 3 times its worst is named', () => {
    const results = [
      { fault: 'a', seed: '1', exit: 1, reached: { x: 4 }, broken: [], caught: [{ title: 'S holds W1 to W7 on the send path: x', runs: 9 }, { title: 'S fixed', runs: null }] },
      { fault: 'a', seed: '2', exit: 1, reached: { x: 5 }, broken: [], caught: [{ title: 'S holds W1 to W7 on the send path: x', runs: 120 }, { title: 'S holds W1 to W11 when a script proposes: y', runs: 30 }] },
      { fault: 'b', seed: '1', exit: 0, reached: { x: 0 }, broken: [], caught: [] },
    ]
    const s = summarize(results)
    expect(s.faults).toEqual([
      { id: 'a', seeds: 2, missed: 0, reached: 4, runsToCatch: 30, fixed: 1 },
      { id: 'b', seeds: 1, missed: 1, reached: 0, runsToCatch: Infinity, fixed: 0 },
    ])
    expect(s.missed).toEqual(['b'])
    expect(s.properties).toEqual([
      { title: 'S holds W1 to W11 when a script proposes: y', tier: 'write-safety.scripts', pr: 80, worst: 30, fault: 'a', ok: false },
      { title: 'S holds W1 to W7 on the send path: x', tier: 'write-safety.send-path', pr: 300, worst: 120, fault: 'a', ok: false },
    ])
    const lines = summaryLines(s, ['1', '2']).join('\n')
    expect(lines).toContain('1 not caught on every seed')
    expect(lines).toContain('| `b` | 0 of 1 **MISSED** | 0 | none | 0 |')
  })
})
