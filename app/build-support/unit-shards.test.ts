import { fc, test } from '@fast-check/vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestSpecification, Vitest } from 'vitest/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import UnitShardSequencer from './unit-shard-sequencer.ts'
import { durationsOf, keyOf, plan, readTimings, TIMINGS_FORMAT } from './unit-shards.ts'
import type { UnitFile } from './unit-shards.ts'

const filesArb = fc.uniqueArray(fc.record({ project: fc.constantFrom('node', 'server'), file: fc.stringMatching(/^[a-z]{1,8}\/[a-z]{1,8}\.test\.ts$/) }), { selector: f => keyOf(f.project, f.file), maxLength: 60 })
const timesFor = (files: UnitFile[], ms: (number | null)[]) => Object.fromEntries(files.flatMap((f, i) => (ms[i] == null ? [] : [[keyOf(f.project, f.file), ms[i]]])))

describe('plan: the unit shards by measured time', () => {
  test.prop([filesArb, fc.array(fc.option(fc.nat({ max: 400_000 })), { maxLength: 60 }), fc.integer({ min: 1, max: 8 })])(
    'every file lands in exactly one shard, the same inputs give the same shards, and no shard runs past the mean by more than the longest file',
    (files, ms, count) => {
      const times = timesFor(files, ms)
      const shards = plan(files, times, count)
      expect(shards).toHaveLength(count)
      expect(shards.flatMap(s => s.keys).sort()).toEqual(files.map(f => keyOf(f.project, f.file)).sort())
      expect(plan([...files].reverse(), times, count)).toEqual(shards)
      const total = shards.reduce((n, s) => n + s.ms, 0)
      const longest = Math.max(0, ...files.map(f => times[keyOf(f.project, f.file)] ?? 0))
      const fresh = shards.reduce((n, s) => n + s.fresh, 0)
      if (fresh === 0) for (const s of shards) expect(s.ms).toBeLessThanOrEqual(total / count + longest + 1e-6)
    },
  )

  it('splits the slow files apart: the three write-safety files go to three shards', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f'].map(f => ({ project: 'server', file: `${f}.test.ts` }))
    const shards = plan(files, { 'server|a.test.ts': 160_000, 'server|b.test.ts': 150_000, 'server|c.test.ts': 140_000, 'server|d.test.ts': 10_000, 'server|e.test.ts': 10_000, 'server|f.test.ts': 10_000 }, 3)
    expect(shards.map(s => s.keys[0])).toEqual(['server|a.test.ts', 'server|b.test.ts', 'server|c.test.ts'])
  })

  it("a file with no time counts as its project's mean, and is counted as fresh", () => {
    const files = [{ project: 'node', file: 'x.test.ts' }, { project: 'node', file: 'y.test.ts' }, { project: 'server', file: 'new.test.ts' }, { project: 'server', file: 'old.test.ts' }]
    const shards = plan(files, { 'node|x.test.ts': 1_000, 'node|y.test.ts': 3_000, 'server|old.test.ts': 90_000 }, 2)
    const withNew = shards.find(s => s.keys.includes('server|new.test.ts'))!
    expect(withNew.fresh).toBe(1)
    expect(shards.reduce((n, s) => n + s.ms, 0)).toBe(1_000 + 3_000 + 90_000 + 90_000)
  })

  it('refuses a file listed twice and a shard count below 1', () => {
    expect(() => plan([{ project: 'node', file: 'a' }, { project: 'node', file: 'a' }], {}, 2)).toThrow('listed twice')
    expect(() => plan([], {}, 0)).toThrow('0 shards')
  })
})

describe('the timings file and the metrics it is made from', () => {
  const write = (data: unknown) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'unit-timings-')), 'timings.json')
    writeFileSync(file, JSON.stringify(data))
    return file
  }

  it('reads a good file and refuses another format, a run with no times, or no why', () => {
    expect(readTimings(write({ format: TIMINGS_FORMAT, run: 7, why: 'run 7', files: { 'node|a': 5 } })).files).toEqual({ 'node|a': 5 })
    expect(readTimings(write({ format: TIMINGS_FORMAT, run: null, why: 'none', files: {} })).run).toBeNull()
    expect(() => readTimings(write({ format: 'e2e-timings/1', run: 7, why: 'x', files: {} }))).toThrow('not a unit-timings/1 file')
    expect(() => readTimings(write({ format: TIMINGS_FORMAT, run: 7, why: 'x' }))).toThrow('no run or no per-file times')
    expect(() => readTimings(write({ format: TIMINGS_FORMAT, run: null, files: {} }))).toThrow('no why')
  })

  it('takes each file time from the metrics, and says which metrics file had none', () => {
    expect(durationsOf([{ fileTimes: [{ project: 'node', file: 'a', ms: 5 }] }, { fileTimes: [{ project: 'server', file: 'b', ms: 9 }, { project: 'node', file: 'a', ms: 7 }] }]))
      .toEqual({ files: { 'node|a': 7, 'server|b': 9 } })
    expect(durationsOf([{ fileTimes: [] }, { error: 'boom' }])).toEqual({ missing: 'a unit metrics file has no fileTimes (it says: boom)' })
  })
})

describe('UnitShardSequencer: the split vitest.config.ts names', () => {
  const root = '/app'
  const spec = (project: string, file: string) => ({ project: { name: project }, moduleId: `${root}/${file}` }) as unknown as TestSpecification
  const specs = [spec('node', 'a.test.ts'), spec('server', 'b.test.ts'), spec('server', 'c.test.ts'), spec('node', 'd.test.ts'), spec('server', 'e.test.ts')]
  const sequencer = (index: number, count: number) => new UnitShardSequencer({ config: { root, shard: { index, count } } } as unknown as Vitest)
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('with timings, the shards together run every file once, each split by time', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'unit-timings-')), 'timings.json')
    writeFileSync(file, JSON.stringify({ format: TIMINGS_FORMAT, run: 3, why: 'run 3', files: { 'server|b.test.ts': 100, 'server|c.test.ts': 90, 'node|a.test.ts': 5, 'node|d.test.ts': 5, 'server|e.test.ts': 5 } }))
    vi.stubEnv('UNIT_TIMINGS', file)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const runs = await Promise.all([1, 2].map(i => sequencer(i, 2).shard(specs)))
    expect(runs.flat().map(s => s.moduleId).sort()).toEqual(specs.map(s => s.moduleId).sort())
    expect(runs.map(r => r.some(s => s.moduleId.endsWith('b.test.ts')) && r.some(s => s.moduleId.endsWith('c.test.ts')))).toEqual([false, false])
  })

  it("with no times it is Vitest's own split, after a warning; with no UNIT_TIMINGS, Vitest's own", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'unit-timings-')), 'timings.json')
    writeFileSync(file, JSON.stringify({ format: TIMINGS_FORMAT, run: null, why: 'no run', files: {} }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    // CI sets it for the run this test is part of.
    vi.stubEnv('UNIT_TIMINGS', undefined)
    const plain = await Promise.all([1, 2].map(i => sequencer(i, 2).shard(specs)))
    vi.stubEnv('UNIT_TIMINGS', file)
    const warned = await Promise.all([1, 2].map(i => sequencer(i, 2).shard(specs)))
    expect(warned).toEqual(plain)
    expect(log.mock.calls.flat().join('\n')).toContain("::warning::No unit timings (no run), so unit 1/2 splits by Vitest's hash.")
  })
})
