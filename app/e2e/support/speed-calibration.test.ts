// The speed bench's calibration file (speed-calibration.ts). Ways it could fail, written first:
// - what the first test and S2 measured lives only in the process that measured it, so the `CAL` line, run by a fresh
//   worker after a failed test, prints null for `do_d1_ms` and `edge_ms.before`;
// - a run reads what an earlier run left behind;
// - S2's runs without a `record.start.facts_ms` count as a read, or the medians are off.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

let dirs: string[] = []
const fileIn = () => {
  const d = mkdtempSync(join(tmpdir(), 'speed-cal-'))
  dirs.push(d)
  return join(d, 'calibration.json')
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

/** The module as a worker started after a failed test loads it: a fresh instance, nothing carried in memory. */
const freshModule = async () => {
  vi.resetModules()
  return import('./speed-calibration.ts')
}

describe("the speed bench's calibration", () => {
  it('reaches the CAL line from another worker: the reads before S1 and S2\'s facts both count', async () => {
    const path = fileIn()
    const first = await freshModule()
    first.startCalibration(path, { edge: [40, 30, 50], colo: 'SEA' })
    first.keepFacts(path, [{ 'record.start.facts_ms': 62 }, { 'record.start.facts_ms': 70 }, { send_ack_ms: 5 }, { 'record.start.facts_ms': 41 }])
    const later = await freshModule()
    const line = later.calibrationLine(later.readCalibration(path), { colo: 'SEA', edge: [130.3] })
    expect(line).toMatchObject({ do_d1_ms: 62, do_d1_runs: 3, edge_ms: { before: 40, after: 130.3, all: 40 }, colo: 'SEA' })
    expect(line.notes).toHaveLength(2)
  })

  it("starts afresh each run: an earlier run's numbers never count", async () => {
    const path = fileIn()
    const m = await freshModule()
    m.startCalibration(path, { edge: [1], colo: 'IAD' })
    m.keepFacts(path, [{ 'record.start.facts_ms': 9 }])
    m.startCalibration(path, { edge: [20], colo: 'SEA' })
    expect(m.readCalibration(path)).toEqual({ edge: [20], colo: 'SEA', facts: [] })
  })

  it('says what is missing when nothing was kept, and a changed data centre', async () => {
    const m = await freshModule()
    const none = m.calibrationLine(m.readCalibration(fileIn()), { colo: 'SEA', edge: [10] })
    expect(none).toMatchObject({ do_d1_ms: null, do_d1_runs: 0, edge_ms: { before: null, after: 10, all: 10 }, colo: 'SEA' })
    expect(none.notes).toEqual(expect.arrayContaining(['S2 gave no record.start.facts_ms, so do_d1_ms is null', 'the pre-S1 edge reads did not run, so edge_ms covers the after reads only']))
    const moved = m.calibrationLine({ edge: [5], colo: 'IAD', facts: [3] }, { colo: 'SEA', edge: [6] })
    expect(moved.notes).toContain('the data centre changed during the run: IAD then SEA')
  })
})
