// The unit metrics reporter's arithmetic (CH-44): per project sums and percentiles, wall time, workers used, the
// migration SQL count, memory in MB, and the table it prints.
import { describe, expect, test } from 'vitest'
import { metricsMarkdown, percentile, summarize } from './unit-metrics-vitest-reporter.mjs'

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
    expect(md).toContain('298 statements in 3 round trips (57 one migration at a time), 596 in all')
    expect(md).toContain('peak 5120 MB of 16384 MB')
  })

  test('a project with no timing reads n/a, not a number', () => {
    const m = summarize({ files: [file('node', 0, { start: undefined, end: undefined })], wall: 1, maxWorkers: 1, availableParallelism: 1 })
    expect(m.projects.node.wall).toBeUndefined()
    expect(metricsMarkdown(m)).toContain('| Wall, first file queued to last file done (s) | n/a |')
  })
})
