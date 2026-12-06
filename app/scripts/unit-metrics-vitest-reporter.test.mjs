// The unit metrics reporter's arithmetic (CH-44): per project sums and percentiles, wall time, workers used, the
// migration SQL count, memory in MB, and the table it prints.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import UnitMetricsReporter, { metricsMarkdown, percentile, summarize } from './unit-metrics-vitest-reporter.mjs'

const file = (project, setup, o = {}) => ({ project, setup, environment: 1, prepare: 2, collect: 3, tests: 4, start: 1_000, end: 2_000, worker: 1, ...o })

describe('unit metrics', () => {
  test('percentile is nearest rank', () => {
    expect(percentile([], 50)).toBeUndefined()
    expect(percentile([5, 1, 3], 50)).toBe(3)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9)
  })

  test('sums and spreads per project, in seconds, and counts the server files\' SQL', () => {
    const m = summarize({
      files: [
        file('server', 1_000, { worker: 1, start: 0, end: 5_000 }), file('server', 3_000, { worker: 2, start: 1_000, end: 9_000 }),
        file('node', 0, { worker: 3 }),
      ],
      wall: 12_345, maxWorkers: 3, availableParallelism: 4,
      memory: { total: 16 * 2 ** 30, baselineInUse: 2 ** 30, peakInUse: 5 * 2 ** 30, ownPeakRss: 300 * 2 ** 20, samples: 12 },
      sql: { migrations: 55, statements: 241 },
    })
    expect(m.wall).toBe(12.345)
    expect(m.projects.server).toMatchObject({ files: 2, setupFiles: 2, setupSum: 4, setupP50: 1, setupP90: 3, setupMax: 3, testsSum: 0.008, wall: 9, workersUsed: 2 })
    expect(m.projects.node).toMatchObject({ files: 1, setupFiles: 0, setupSum: 0, wall: 1, workersUsed: 1 })
    expect(m.sql).toEqual({ migrations: 55, statementsPerFile: 298, statementsTotal: 596, roundTripsPerFile: { oneBatch: 3, perMigration: 57 } })
    expect(m.memory).toEqual({ peakInUseMb: 5120, baselineInUseMb: 1024, totalMb: 16384, reporterPeakRssMb: 300, samples: 12 })
    const md = metricsMarkdown(m)
    expect(md).toContain('| Measure | node | server |')
    expect(md).toContain('| Setup, sum / p50 / p90 / max (s) | 0 / 0 / 0 / 0 | 4 / 1 / 3 / 3 |')
    expect(md).toContain('Workers: 3 resolved, 4 CPUs available.')
    expect(md).toContain('SQL per server file, derived from the migration files (not measured): 298 statements in 3 round trips (57 one migration at a time), 596 in all')
    expect(md).toContain('peak 5120 MB of 16384 MB')
  })

  test('an error while measuring leaves the run alone: an error marker and a ::warning::, no throw (round 1)', async () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'unit-metrics-')), 'metrics.json')
    vi.stubEnv('UNIT_METRICS_OUT', out)
    vi.stubEnv('GITHUB_STEP_SUMMARY', '')
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const r = new UnitMetricsReporter()
      r.onInit({ config: { maxWorkers: 2 } })
      const broken = { moduleId: '/x.test.ts', project: { name: 'node' }, diagnostic: () => { throw new Error('no diagnostic\nsecond line') } }
      await expect(r.onTestRunEnd([broken])).resolves.toBeUndefined()
      expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ error: 'unit metrics not measured: no diagnostic second line' })
      expect(write.mock.calls.map(c => String(c[0])).join('')).toContain('::warning::unit metrics not measured: no diagnostic second line')
    } finally {
      write.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  test('a project with no timing reads n/a, not a number', () => {
    const m = summarize({ files: [file('node', 0, { start: undefined, end: undefined })], wall: 1, maxWorkers: 1, availableParallelism: 1 })
    expect(m.projects.node.wall).toBeUndefined()
    expect(metricsMarkdown(m)).toContain('| Wall, first file queued to last file done (s) | n/a |')
  })
})
