// A slot of the store check made while tools are switched off for it (the routine sheet's "Reads" list), on the real
// tick over the migrated test D1, with the hub's connection list faked and the reference fake of `runs.submit`, which
// hashes a submit as the BrandAgent does. Ways it can fail, written first:
//  1. the slot's turn starts without the tools' connections switched off, so it can list and call them;
//  2. a re-submit sends another list (the setting or the hub's list changed since), which the BrandAgent refuses as a
//     reused key, or the hub is asked again;
//  3. the hub can't say which connections those are and the turn starts anyway;
//  4. a brand with nothing switched off carries a list to leave out, or a team routine pays a hub call or carries a list;
//  5. a Run now is made without the list a scheduled slot gets;
//  6. members' own connections crowd a brand connection out of the list, or a list too long is cut without a word;
//  7. a slot that is already late, or whose routine is off or gone, waits on the hub before it closes;
//  8. the check's turn isn't told which connected tools to read (by the vendor and its tools' prefix), names one
//     switched off, unreadable or a member's own, or a re-submit names another set.
// The last layer, the hub hiding a connection named in a run's scope, is hub/connections/read.test.ts.
import { beforeEach, describe, expect, it } from 'vitest'
import { TOOLS_OFF_MAX } from '../../shared/contract/connections.ts'
import { CHECK_OFF_SETTING } from '../../shared/contract/settings-table.ts'
import type { SendTurnResult } from '../../shared/contract/runs.ts'
import type { Refusal } from '../do/brand-agent/ports.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { internalSubmit } from '../do/brand-agent/task-ops.ts'
import { d1Chat, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import { END_KIND, submitOf } from './render.ts'
import type { StoredSubmit } from './render.ts'
import { runNow } from './store.ts'
import { MIN, addPerson, at, callTool, db, fresh, harness, insertRoutine, listAccounts, routine, setSetting, setStage, setZone, slotsOf } from './test-kit.ts'
import type { Harness } from './test-kit.ts'
import { RETRY_MS, TICK_ID, TICK_KIND, connectionsOfTools, routineTick } from './tick.ts'
import { toolsOffOf } from './tools-off.ts'

const CHECK = 'routine-morning-check'
const D1 = '2026-06-01'
const SIX = at(`${D1}T10:00:00Z`) // 06:00 in New York

/** A connection as the hub lists it, at the address that earns its logo. */
const connection = (slug: string, mcp: string, owner: string | null = null) => ({
  accountId: `mcp:${slug}`, slug, generation: 1, policyRev: 1, transport: 'https', path: 'signin', connector: null, trusted: false, paused: false, state: 'live', list: null,
  tools: [{ name: 'list_things', hubName: `${slug}_list_things`, defHash: 'a'.repeat(64), mode: 'read', hidden: null }], owner, destinations: { mcp },
})
const STRIPE = 'https://mcp.stripe.com/'
const BRAND = [connection('payments', STRIPE), connection('email', 'https://mcp.klaviyo.com/mcp'), connection('notes', 'https://notes.example.com/mcp'), connection('mine', STRIPE, 'm_someone')]

class FakeConnect {
  asked = 0
  answer: () => unknown = () => ({ ok: true, value: BRAND })
  async listConnections(): Promise<never> {
    this.asked++
    return this.answer() as never
  }
  listAccounts = listAccounts
}

const tick = (h: Harness, connect: FakeConnect, now: number) => {
  const task: DueTask = { id: TICK_ID, kind: TICK_KIND, gen: 1, dueAtMs: now, payload: null, attempts: 0 }
  return routineTick(task, { ...h.ctx(now), env: { DB: db, HUB: { callTool }, HUB_CONNECT: connect } as unknown as Env })
}
const storeCheck = () => insertRoutine(routine({ id: CHECK, origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: SIX - MIN }))
const stored = (json: string) => JSON.parse(json) as StoredSubmit

beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
  await setStage('Act')
  await setSetting(CHECK_OFF_SETTING, null)
})

describe('the store check with Stripe switched off', () => {
  it("starts its turn with every brand Stripe connection switched off, never a member's own, and nothing else (failure 1)", async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [s] = await slotsOf(CHECK)
    expect(s.state).toBe('started')
    expect([toolsOffOf(s.submit_json), stored(s.submit_json).connectionsOff]).toEqual([['stripe'], ['mcp:payments']])
    expect(h.runs.byChat(s.chat_id)!.submit.input.connectionsOff).toEqual(['mcp:payments'])
    expect(connect.asked).toBe(1)
  })

  it('a re-submit sends the same list whatever changed since, and never asks the hub again (failure 2)', async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    // The pool is full: the row stays claimed with its list already on it.
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'pool_full' } })
    await tick(h, connect, SIX)
    const [waiting] = await slotsOf(CHECK)
    expect([waiting.state, stored(waiting.submit_json).connectionsOff]).toEqual(['claimed', ['mcp:payments']])
    // An Admin flips the switches and a second Stripe is connected before the retry.
    await setSetting(CHECK_OFF_SETTING, 'klaviyo')
    connect.answer = () => ({ ok: true, value: [...BRAND, connection('payments2', STRIPE)] })
    h.runs.refuse = undefined
    await tick(h, connect, SIX + RETRY_MS)
    const [started] = await slotsOf(CHECK)
    const turn = h.runs.byChat(started.chat_id)!
    expect([started.state, turn.submit.input.connectionsOff, started.submit_json]).toEqual(['started', ['mcp:payments'], waiting.submit_json])
    // The answer to the submit is lost and the row is worked again: the BrandAgent sees the same payload, so the same turn.
    await db.prepare("UPDATE routine_slots SET state = 'claimed', run_id = NULL, turn_id = NULL, started_at_ms = NULL WHERE slot_key = ?").bind(started.slot_key).run()
    await tick(h, connect, SIX + 2 * RETRY_MS)
    const [again] = await slotsOf(CHECK)
    expect([again.state, again.turn_id, h.runs.turns.size]).toEqual(['started', turn.turnId, 1])
    expect(connect.asked).toBe(1)
  })

  it("doesn't start while the hub can't list the connections, then starts with them (failure 3)", async () => {
    const h = harness()
    const connect = new FakeConnect()
    connect.answer = () => ({ ok: false, error: { code: 'unavailable' } })
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [held] = await slotsOf(CHECK)
    expect([held.state, held.submit_failures, stored(held.submit_json).connectionsOff, h.runs.calls]).toEqual(['claimed', 0, undefined, 0])
    connect.answer = () => ({ ok: true, value: BRAND })
    await tick(h, connect, SIX + RETRY_MS)
    const [s] = await slotsOf(CHECK)
    expect([s.state, h.runs.byChat(s.chat_id)!.submit.input.connectionsOff]).toEqual(['started', ['mcp:payments']])
  })

  it('a hub that is down for a while holds the check back without using up its tries, whether it answers so or throws; the check starts once the hub is back', async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    for (let i = 0; i <= 3; i++) {
      connect.answer = i % 2 === 0 ? () => ({ ok: false, error: { code: 'unavailable' } }) : () => { throw new Error('the hub is unreachable') }
      await tick(h, connect, SIX + i * RETRY_MS)
    }
    expect((await slotsOf(CHECK)).map(s => [s.state, s.submit_failures, s.next_attempt_ms])).toEqual([['claimed', 0, SIX + 4 * RETRY_MS]])
    expect(connect.asked).toBe(4)
    connect.answer = () => ({ ok: true, value: BRAND })
    await tick(h, connect, SIX + 4 * RETRY_MS)
    expect((await slotsOf(CHECK)).map(s => s.state)).toEqual(['started'])
    expect(h.runs.turns.size).toBe(1)
  })

  it('a hub still down when the time to start has passed: the check is missed, never refused', async () => {
    const h = harness()
    const connect = new FakeConnect()
    connect.answer = () => ({ ok: false, error: { code: 'unavailable' } })
    await storeCheck()
    await tick(h, connect, SIX)
    await tick(h, connect, SIX + 5 * MIN)
    await tick(h, connect, SIX + 11 * MIN)
    expect((await slotsOf(CHECK)).map(s => [s.state, s.reason])).toEqual([['missed', 'late']])
    expect(h.runs.calls).toBe(0)
  })

  it('more brand connections than a turn can be told to leave out: the slot is never submitted (failure 6)', async () => {
    const h = harness()
    const connect = new FakeConnect()
    connect.answer = () => ({ ok: true, value: Array.from({ length: TOOLS_OFF_MAX + 1 }, (_, i) => connection(`pay${i}`, STRIPE)) })
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [held] = await slotsOf(CHECK)
    expect([held.state, held.submit_failures, stored(held.submit_json).connectionsOff, h.runs.calls]).toEqual(['claimed', 1, undefined, 0])
  })

  it('a slot already late closes as missed without asking the hub, which is down (failure 7)', async () => {
    const h = harness()
    const connect = new FakeConnect()
    connect.answer = () => ({ ok: false, error: { code: 'unavailable' } })
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [held] = await slotsOf(CHECK)
    expect([held.state, held.submit_failures, connect.asked]).toEqual(['claimed', 0, 1])
    // Past its on-time window with the hub still down: it is late, whatever the hub would have said.
    await tick(h, connect, held.deadline_ms + MIN)
    const [late] = await slotsOf(CHECK)
    expect([late.state, late.reason, late.submit_failures, connect.asked, h.runs.calls]).toEqual(['missed', 'late', 0, 1, 0])
  })

  it('a slot whose routine was switched off closes as skipped without asking the hub (failure 7)', async () => {
    const h = harness()
    const connect = new FakeConnect()
    connect.answer = () => ({ ok: false, error: { code: 'unavailable' } })
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    await db.prepare('UPDATE routines SET enabled = 0 WHERE id = ?').bind(CHECK).run()
    await tick(h, connect, SIX + RETRY_MS)
    const [s] = await slotsOf(CHECK)
    expect([s.state, s.reason, connect.asked, h.runs.calls]).toEqual(['skipped', 'disabled', 1, 0])
  })

  it("a routine switched off while the hub was answering closes the slot as skipped: the row is checked again before the run", async () => {
    const h = harness()
    const connect = new FakeConnect()
    connect.answer = async () => {
      await db.prepare('UPDATE routines SET enabled = 0 WHERE id = ?').bind(CHECK).run()
      return { ok: true, value: BRAND }
    }
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [s] = await slotsOf(CHECK)
    expect([s.state, s.reason, connect.asked, h.runs.calls]).toEqual(['skipped', 'disabled', 1, 0])
  })

  it('a switched-off tool the brand never connected leaves nothing to switch off, asked once', async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'gorgias')
    h.runs.refuse = () => ({ refused: { code: 'rate_limited' } })
    await tick(h, connect, SIX)
    h.runs.refuse = undefined
    await tick(h, connect, SIX + RETRY_MS)
    const [s] = await slotsOf(CHECK)
    expect([s.state, toolsOffOf(s.submit_json), stored(s.submit_json).connectionsOff, connect.asked]).toEqual(['started', ['gorgias'], [], 1])
    expect('connectionsOff' in h.runs.byChat(s.chat_id)!.submit.input).toBe(false)
  })
})

describe('everything else is as it was (failure 4)', () => {
  it('nothing switched off: no list to leave out; the hub is asked once, for the tools to read', async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    await tick(h, connect, SIX)
    const [s] = await slotsOf(CHECK)
    expect([s.state, toolsOffOf(s.submit_json), 'toolsOff' in stored(s.submit_json), 'connectionsOff' in stored(s.submit_json), connect.asked]).toEqual(['started', [], false, false, 1])
    expect('connectionsOff' in h.runs.byChat(s.chat_id)!.submit.input).toBe(false)
  })

  it("a team routine never takes the store check's list", async () => {
    const h = harness()
    const connect = new FakeConnect()
    const creator = await addPerson('m_tools_off_creator')
    const r = await insertRoutine(routine({ creator_id: creator, checked_until_ms: SIX - MIN }))
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [s] = await slotsOf(r.id)
    expect([s.state, toolsOffOf(s.submit_json), connect.asked]).toEqual(['started', [], 0])
  })
})

describe("the check's turn names the connected tools to read (failure 8)", () => {
  const line = (tools: string) => `Connected tools to read in this check, besides the store: ${tools}. Before you return the result, load each one's read tools with tool search and read it: a connected tool you never read counts as not read.`
  const text = (h: Harness, chatId: string) => h.runs.byChat(chatId)!.submit.input.text

  it("names each brand connection the check reads by its vendor and tools' prefix, before the closing Now line; never a member's own or an unknown tool", async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    await tick(h, connect, SIX)
    const [s] = await slotsOf(CHECK)
    expect(stored(s.submit_json).readTools).toEqual([{ name: 'Stripe', slug: 'payments' }, { name: 'Klaviyo', slug: 'email' }])
    const sentText = text(h, s.chat_id)
    expect(sentText).toBe(`${s.prompt_text.slice(0, s.prompt_text.lastIndexOf('\n\nNow: '))}\n\n${line('Stripe (tools named `payments_*`); Klaviyo (tools named `email_*`)')}${s.prompt_text.slice(s.prompt_text.lastIndexOf('\n\nNow: '))}`)
    expect(sentText.split('\n').at(-1)).toMatch(/^Now: /)
  })

  it('names neither a switched-off tool nor one it cannot read now (paused, signed out, no read tool); with none left, no line', async () => {
    const h = harness()
    const connect = new FakeConnect()
    const paused = { ...connection('email', 'https://mcp.klaviyo.com/mcp'), paused: true }
    const signedOut = { ...connection('helpdesk', 'https://mcp.gorgias.com/mcp'), state: 'sign_in_again' }
    connect.answer = () => ({ ok: true, value: [connection('payments', STRIPE), paused, signedOut] })
    await storeCheck()
    await setSetting(CHECK_OFF_SETTING, 'stripe')
    await tick(h, connect, SIX)
    const [s] = await slotsOf(CHECK)
    expect([stored(s.submit_json).readTools, connect.asked]).toEqual([[], 1])
    expect(text(h, s.chat_id)).toBe(s.prompt_text)
  })

  it('a re-submit names the same tools whatever the hub says since, and never asks it again', async () => {
    const h = harness()
    const connect = new FakeConnect()
    await storeCheck()
    h.runs.refuse = () => ({ refused: { code: 'rate_limited' } })
    await tick(h, connect, SIX)
    connect.answer = () => ({ ok: true, value: [] })
    h.runs.refuse = undefined
    await tick(h, connect, SIX + RETRY_MS)
    const [s] = await slotsOf(CHECK)
    expect([s.state, stored(s.submit_json).readTools, connect.asked]).toEqual(['started', [{ name: 'Stripe', slug: 'payments' }, { name: 'Klaviyo', slug: 'email' }], 1])
    expect(text(h, s.chat_id)).toContain(line('Stripe (tools named `payments_*`); Klaviyo (tools named `email_*`)'))
  })
})

describe('a Run now of the store check (failure 5)', () => {
  it('is made with the tools switched off then, and its turn starts without their connections', async () => {
    const h = harness()
    const connect = new FakeConnect()
    const admin = await addPerson('m_tools_off_admin', 'admin')
    // Not due on its own: only the Run now makes a slot.
    await insertRoutine(routine({ id: CHECK, origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: SIX + 60 * MIN }))
    await setSetting(CHECK_OFF_SETTING, 'stripe\nklaviyo')
    const o = await runNow(db, CHECK, 'run-now-key-1', { nowMs: SIX + 30 * MIN, actorId: admin, requestId: 'req-run-now' })
    if (!('ok' in o)) throw new Error('Run now was refused')
    expect(toolsOffOf(o.ok.submit_json)).toEqual(['stripe', 'klaviyo'])
    await setSetting(CHECK_OFF_SETTING, null)
    await tick(h, connect, SIX + 30 * MIN)
    const [s] = await slotsOf(CHECK)
    expect([s.state, h.runs.byChat(s.chat_id)!.submit.input.connectionsOff]).toEqual(['started', ['mcp:email', 'mcp:payments']])
  })
})

describe("the turn the BrandAgent starts from such a slot (failure 1, at the run's start)", () => {
  const slot = (key: string, connectionsOff: string[]) => ({
    slot_key: `now|${CHECK}|${key}`, chat_id: 'rc-tools-off', client_key: `rs_${key}`, prompt_text: 'Check the store.',
    submit_json: JSON.stringify({
      model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'high', sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null, priority: 'next',
      toolsOff: ['stripe'], connectionsOff,
    }),
  })
  const sent = (r: SendTurnResult | Refusal): SendTurnResult => {
    if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
    return r
  }

  it("keeps the list on the turn and on the run's grant, which is what the hub hides a connection by", () => inAgent(async h => {
    await d1Chat('rc-tools-off', 'm_system')
    const a = sent(await internalSubmit(h.core, h.sql, h.registry, submitOf(slot('grantkey01', ['mcp:mine', 'mcp:payments']))))
    await settle()
    expect(h.turn(a.turnId).connections_off_json).toBe('["mcp:mine","mcp:payments"]')
    const hash = h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', a.turnId).one().token_hash
    // The grant every hub call of the run is made with (egress/hub.ts sends its list as the scope's `connectionsOff`; the
    // hub then neither lists nor runs those connections: hub/connections/read.test.ts).
    expect(h.core.checkRunToken(hash, 'mcp')).toMatchObject({ turnId: a.turnId, connectionsOff: ['mcp:mine', 'mcp:payments'] })
    // The same slot again is the same turn; the same key with another list would be another payload.
    expect(sent(await internalSubmit(h.core, h.sql, h.registry, submitOf(slot('grantkey01', ['mcp:mine', 'mcp:payments']))))).toEqual({ ...a, position: expect.any(String) })
    expect(await internalSubmit(h.core, h.sql, h.registry, submitOf(slot('grantkey01', ['mcp:payments'])))).toEqual({ refused: { code: 'conflict', reason: 'key_reused' } })
  }, { handlers: { [END_KIND]: async () => ({ done: true }) } }))

  it('a slot that leaves tools out is never sent before their connections are on it', () => {
    const unpinned = { ...slot('grantkey02', []), submit_json: JSON.stringify({ priority: 'next', toolsOff: ['stripe'] }) }
    expect(() => submitOf(unpinned)).toThrow('holds no connections for them yet')
  })
})

describe('which connections a tool is', () => {
  it("each connection whose address earns the logo, sorted, once; a failed list throws", async () => {
    const connect = new FakeConnect()
    connect.answer = () => ({ ok: true, value: [...BRAND, connection('payments', STRIPE), { accountId: 'mcp:broken' }] })
    expect(await connectionsOfTools(connect, ['stripe', 'klaviyo'], 'req')).toEqual(['mcp:email', 'mcp:payments'])
    expect(await connectionsOfTools(connect, ['gorgias'], 'req')).toEqual([])
    connect.answer = () => ({ ok: false, error: { code: 'unavailable' } })
    await expect(connectionsOfTools(connect, ['stripe'], 'req')).rejects.toThrow("the hub's connection list failed (unavailable)")
  })

  it("members' own connections never crowd the brand's out, and a list too long throws instead of being cut (failure 6)", async () => {
    const connect = new FakeConnect()
    const personal = Array.from({ length: TOOLS_OFF_MAX }, (_, i) => connection(`a${i}`, STRIPE, `m_person_${i}`))
    // The brand's own sorts last: a cut to the first TOOLS_OFF_MAX would drop it.
    connect.answer = () => ({ ok: true, value: [...personal, connection('zbrand', STRIPE)] })
    expect(await connectionsOfTools(connect, ['stripe'], 'req')).toEqual(['mcp:zbrand'])
    const most = Array.from({ length: TOOLS_OFF_MAX }, (_, i) => connection(`pay${String(i).padStart(2, '0')}`, STRIPE))
    connect.answer = () => ({ ok: true, value: most })
    expect(await connectionsOfTools(connect, ['stripe'], 'req')).toHaveLength(TOOLS_OFF_MAX)
    connect.answer = () => ({ ok: true, value: [...most, connection('onemore', STRIPE)] })
    await expect(connectionsOfTools(connect, ['stripe'], 'req')).rejects.toThrow(`${TOOLS_OFF_MAX + 1} connections to leave out, over the ${TOOLS_OFF_MAX} a turn takes`)
  })
})
