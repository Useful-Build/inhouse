// The Worker's side of the kept session process (`SESSION_KEEP`, runner decision 0035): each turn's start says
// `keepSession` exactly while the switch is on, so turning the switch off stops keeping on the chat's next message, even
// in a container that was never restarted (the runner reads its own switch only at its start). `live` (`STREAM_LIVE`)
// rides the same way, so a run started after the switch went off makes no live frames.
import { describe, expect, it } from 'vitest'
import { RunStart } from '../../../shared/protocol/index.ts'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { SPEED_SWITCHES } from '../../speed-switches.ts'
import { inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Refusal } from './ports.ts'

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}

describe('the start of a turn and the kept session', () => {
  it('says keepSession exactly when the SESSION_KEEP switch is on', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-keep01'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(s => s.runId === a.turnId)!
    expect(RunStart.safeParse(start).success).toBe(true)
    expect('keepSession' in start).toBe(SPEED_SWITCHES.SESSION_KEEP)
  }))

  it('says live exactly when the STREAM_LIVE switch is on', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-live01'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(s => s.runId === a.turnId)!
    expect(RunStart.safeParse(start).success).toBe(true)
    expect('live' in start).toBe(SPEED_SWITCHES.STREAM_LIVE)
  }))
})
