import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { main } from './unit-shards.mjs'

const dir = () => mkdtempSync(path.join(tmpdir(), 'unit-shards-'))
const read = file => JSON.parse(readFileSync(file, 'utf8'))

describe('unit-shards.mjs: the timings job', () => {
  it('source asks for the unit metrics, and with no run writes a timings file that says why', async () => {
    const out = path.join(dir(), 't.json')
    const asked = []
    const log = []
    expect(await main(['source', '--out', out], l => log.push(l), async o => { asked.push(o); return { run: null, why: 'none of the newest 10' } })).toBe(0)
    expect(asked[0].artifact.test('unit-metrics-3')).toBe(true)
    expect(asked[0].artifact.test('playwright-shard-3')).toBe(false)
    expect(read(out)).toEqual({ format: 'unit-timings/1', run: null, why: 'none of the newest 10', files: {} })
    expect(log.join('\n')).toContain("::warning::No unit timings, so the unit shards split by Vitest's hash: none of the newest 10.")
  })

  it('durations reads every unit-metrics-<n>.json under the folder', async () => {
    const d = dir()
    mkdirSync(path.join(d, 'unit-metrics-1'))
    writeFileSync(path.join(d, 'unit-metrics-1', 'unit-metrics-1.json'), JSON.stringify({ fileTimes: [{ project: 'node', file: 'a.test.ts', ms: 12 }] }))
    writeFileSync(path.join(d, 'unit-metrics-2.json'), JSON.stringify({ fileTimes: [{ project: 'server', file: 'b.test.ts', ms: 30 }] }))
    const out = path.join(d, 't.json')
    expect(await main(['durations', d, '--run', '42', '--out', out], () => {})).toBe(0)
    expect(read(out)).toEqual({ format: 'unit-timings/1', run: 42, why: 'run 42', files: { 'node|a.test.ts': 12, 'server|b.test.ts': 30 } })
  })

  it('durations of a run from before fileTimes, or with no metrics files, is no timings, said so', async () => {
    const d = dir()
    writeFileSync(path.join(d, 'unit-metrics-1.json'), JSON.stringify({ wall: 1 }))
    const out = path.join(d, 't.json')
    const log = []
    expect(await main(['durations', d, '--run', '42', '--out', out], l => log.push(l))).toBe(0)
    expect(read(out)).toMatchObject({ run: null, why: 'run 42: a unit metrics file has no fileTimes' })
    expect(log.join('\n')).toContain('::warning::No unit timings')
    expect(await main(['durations', dir(), '--run', '42', '--out', out], () => {})).toBe(0)
    expect(read(out)).toMatchObject({ run: null, why: "run 42's unit-metrics-* artifacts hold no unit-metrics-<n>.json" })
  })
})
