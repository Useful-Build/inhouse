// The spend-hold measurement (evals/spend-hold.ts, its write-up 2026-12-04-s45-spend-hold.md). Fails if the committed numbers
// aren't what the script prints, if a minimum balance leaves out the ledger's $0.05 extend rounding (a
// raw price labelled as the balance that refuses), or if the script's copies of the ledger's constants drift.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const app = fileURLToPath(new URL('../', import.meta.url))
type Row = { inputTokens: number; call: number; callAtFloor: number; minBalance: number; minBalanceWithClamp: number; minBalanceWithSearch: number }
const printed = JSON.parse(execFileSync(process.execPath, ['evals/spend-hold.ts'], { cwd: app, encoding: 'utf8' })) as { models: { label: string; perContext: Row[] }[] }
const at = (label: string, input: number) => printed.models.find(m => m.label === label)!.perContext.find(r => r.inputTokens === input)!

describe('the S-45 spend-hold measurement', () => {
  it('the committed holds.json is what the script prints', () => {
    expect(JSON.parse(readFileSync(new URL('./results/2026-12-04-s45-spend-hold/holds.json', import.meta.url), 'utf8'))).toEqual(printed)
  })

  it('raw cost and the minimum reservable balance are apart, the balance rounded up to the $0.05 extend unit', () => {
    // [raw, balance, raw at the 8,192-token floor, balance clamped]
    const pick = (r: Row) => [r.call, r.minBalance, r.callAtFloor, r.minBalanceWithClamp]
    expect(pick(at('Max', 20_000))).toEqual([1.48, 1.5, 0.53, 0.55])
    expect(pick(at('Smart', 20_000))).toEqual([0.74, 0.75, 0.26, 0.3])
    expect(pick(at('Fast', 20_000))).toEqual([0.37, 0.4, 0.13, 0.25])
    expect(pick(at('Max', 200_000))).toEqual([3.28, 3.3, 2.33, 2.35])
    // Web search is never clamped: its balance is the full worst case's (one search held at 25,000 tokens and its fee).
    expect(at('Fast', 20_000).minBalanceWithSearch).toBe(0.45)
  })

  it("the script's start hold and extend unit are the ledger's", () => {
    const ledger = readFileSync(new URL('../server/usage/ledger.ts', import.meta.url), 'utf8')
    const script = readFileSync(new URL('./spend-hold.ts', import.meta.url), 'utf8')
    for (const name of ['START_HOLD_MICRO', 'EXTEND_UNIT_MICRO']) {
      const value = (src: string) => new RegExp(`const ${name} = ([\\d_]+)`).exec(src)?.[1]
      expect(value(script)).toBe(value(ledger))
      expect(value(script)).toBeDefined()
    }
  })
})
