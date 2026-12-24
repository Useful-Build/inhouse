// A held write's pin against later policy changes (record.ts `withRevs` and `pinHolds`), two tools on one connection.
// Ways it could break, written first:
//  - a change to tool X refuses tool Y's held write, or lets X's own through;
//  - Always allow (Ask each time to On) refuses a write a person approved while the tool asked, or any other change of
//    the level doesn't;
//  - a trust flip, a pause or a settings change lets any tool's held write through;
//  - a confirm that changes nothing (the same level again) refuses a held write it didn't concern;
//  - a record stored before the stamps lets a pin older than its `policyRev` through (it must behave as before: only
//    an exact pin holds), or a stamp it writes past `policyRev` fails the record check.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { checkRecord, checkTransition, pinHolds, preparedRecord, withRevs, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { binding, START_MS } from './testing/kit'

const TOOLS = ['x', 'y'] as const
type ToolName = (typeof TOOLS)[number]
type Mode = 'write' | 'ask' | 'off'

const tool = (name: ToolName, i: number, mode: Mode): ConnectionToolRecord => {
  const hash = i.toString(16).padStart(64, '0')
  return { name, hubName: `helpdesk_${name}`, title: null, description: '', inputSchema: { type: 'object' }, readOnlyHint: false, defHash: hash, mode, confirmedHash: hash, confirmedGen: 1, hidden: null }
}

/** A live connection at `policyRev` 5 with x On and y Ask each time, as stored before the stamps (none set). */
const legacy = (): ConnectionRecord => ({
  ...preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'mem_1', nowMs: START_MS, after: null }),
  policyRev: 5, state: 'live', listed: true, tools: [tool('x', 1, 'write'), tool('y', 2, 'ask')],
})

type Step =
  | { kind: 'mode'; tool: ToolName; mode: Mode }
  | { kind: 'trust' } | { kind: 'pause' } | { kind: 'settings' }
  | { kind: 'same' }
  | { kind: 'pin'; tool: ToolName }

const STEP: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant('mode' as const), tool: fc.constantFrom(...TOOLS), mode: fc.constantFrom<Mode>('write', 'ask', 'off') }),
  fc.constant({ kind: 'trust' as const }), fc.constant({ kind: 'pause' as const }), fc.constant({ kind: 'settings' as const }),
  fc.constant({ kind: 'same' as const }),
  fc.record({ kind: fc.constant('pin' as const), tool: fc.constantFrom(...TOOLS) }),
)

/** The policy change a step makes (always a new `policyRev`, as every confirm takes one), or null for a pin. */
function changed(r: ConnectionRecord, s: Step): ConnectionRecord | null {
  const next = { ...r, policyRev: r.policyRev + 1 }
  switch (s.kind) {
    case 'mode': return { ...next, tools: r.tools.map(t => (t.name === s.tool ? { ...t, mode: s.mode } : t)) }
    case 'trust': return { ...next, trusted: !r.trusted }
    case 'pause': return { ...next, paused: !r.paused }
    case 'settings': return { ...next, binding: { ...r.binding, settings: { ...r.binding.settings, team: String(r.policyRev) } } }
    case 'same': return next
    case 'pin': return null
  }
}

describe('a held write against later policy changes, two tools on one connection', () => {
  test.prop([fc.boolean(), fc.array(STEP, { maxLength: 30 })])(
    "a pin holds exactly while nothing since concerns its tool: its own level, or the connection's trust, pause or settings",
    (stampedFirst, steps) => {
      let stored: ConnectionRecord = stampedFirst ? withRevs(undefined, legacy()) : legacy()
      // The model: when each part last really changed. A record stored before the stamps: every part at its policyRev.
      const last: Record<'shared' | ToolName, number> = { shared: 5, x: 5, y: 5 }
      // Pins taken before the record was read here (older than its policyRev): never hold, as before the stamps.
      const pins: { tool: ToolName; rev: number }[] = [{ tool: 'x', rev: 4 }, { tool: 'y', rev: 4 }]
      for (const s of steps) {
        const next = changed(stored, s)
        if (s.kind === 'pin') {
          pins.push({ tool: s.tool, rev: stored.policyRev })
        } else if (next !== null) {
          const put = withRevs(stored, next)
          expect(checkRecord(put)).toEqual({ ok: true })
          expect(checkTransition(stored, put)).toEqual({ ok: true })
          const was = stored
          stored = put
          // Ask each time to On only loosens, so it's no change to a held write; every other move is.
          const from = s.kind === 'mode' ? was.tools.find(t => t.name === s.tool)!.mode : null
          if (s.kind === 'mode' && from !== s.mode && !(from === 'ask' && s.mode === 'write')) last[s.tool] = stored.policyRev
          if (s.kind === 'trust' || s.kind === 'pause' || s.kind === 'settings') last.shared = stored.policyRev
        }
        for (const p of pins) {
          const expected = p.rev >= 5 && p.rev >= last.shared && p.rev >= last[p.tool]
          expect(pinHolds(stored, p.tool, p.rev), `${p.tool}@${p.rev} at ${stored.policyRev}`).toBe(expected)
        }
      }
      // Today's pin always holds; one from the future never does.
      for (const name of TOOLS) {
        expect(pinHolds(stored, name, stored.policyRev)).toBe(true)
        expect(pinHolds(stored, name, stored.policyRev + 1)).toBe(false)
      }
    },
  )

  test('Always allow keeps the older stamp, for a tool a list added too; a new sign-in or a tool never confirmed takes a new one', () => {
    const put = (from: Partial<ConnectionToolRecord>, to: Partial<ConnectionToolRecord> = {}) => {
      const asking = withRevs(undefined, { ...legacy(), tools: [{ ...tool('y', 2, 'ask'), ...from }] })
      const { added: _, ...held } = asking.tools[0]!
      return pinHolds(withRevs(asking, { ...asking, policyRev: 6, tools: [{ ...held, mode: 'write', ...to }] }), 'y', 5)
    }
    expect(put({})).toBe(true)
    expect(put({ added: true })).toBe(true)
    expect(put({}, { confirmedGen: 2 })).toBe(false)
    expect(put({}, { mode: 'read' })).toBe(false)
    expect(put({ mode: 'new', confirmedHash: null, confirmedGen: null }, { confirmedHash: tool('y', 2, 'ask').defHash, confirmedGen: 1 })).toBe(false)
  })

  test('a record stored before the stamps behaves as before: only a pin at its policyRev holds', () => {
    const r = legacy()
    for (const name of TOOLS) {
      expect(pinHolds(r, name, 5)).toBe(true)
      expect(pinHolds(r, name, 4)).toBe(false)
    }
  })
})
