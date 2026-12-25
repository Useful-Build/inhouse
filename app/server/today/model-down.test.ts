// A store check its turn's model service ended: what its slot, its report and Today say. Ways it can fail, written down
// first: (1) the reason isn't stored, so Today points at the Shopify connection; (2) a failure of ours, or one with no
// status, is blamed on the model service; (3) the tool it read last is named as what failed;
// (4) one of our own limits is blamed on the model service.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { todayStore } from './store.ts'
import { addSlot, hubWith, tool } from './test-kit.ts'

const db = env.DB
const at = (iso: string) => Date.parse(iso)
const HUB = hubWith([{ ...tool('shopify'), name: 'orders_search' }])

/** A 6:00 AM check that read the orders and whose turn then failed so: its slot and the one card Today shows. */
async function failedCheck(failure: string, apiStatus: number | undefined, ownLimit?: TurnEndPayload['ownLimit']) {
  const s = await addSlot({ claimed: at('2026-06-01T10:00:00Z') })
  await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 100, 'c', 'm_system', 'PreToolUse', 'mcp__apps__orders_search', 'allow', 1, 'x', 1)").bind(s.turnId).run()
  const nowMs = at('2026-06-01T10:03:00Z')
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'failed', failure, structuredOutput: null, ...(apiStatus === undefined ? {} : { apiStatus }), ...(ownLimit === undefined ? {} : { ownLimit }) }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
  const connect = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }
  await routineEnd(task, { nowMs, env: { DB: db, HUB, HUB_CONNECT: connect } as unknown as Env, scheduler: new FakeScheduler(), agent: { changed: () => {} } })
  const slot = await db.prepare('SELECT failure, result_text, failed_step, read_areas_json, report_text FROM routine_slots WHERE slot_key = ?').bind(s.key).first()
  const { items } = await todayStore({ db }).read(at('2026-06-01T10:05:00Z'))
  return { slot, cards: items.map(i => [i.title, i.sub, i.next]) }
}

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM routine_slots'), db.prepare('DELETE FROM tool_calls'), db.prepare('DELETE FROM today_items')])
})

describe('a store check whose turn failed', () => {
  it.each([400, 401, 402, 429, 500, 503, 529])('on the API status %i: the model service is the reason, and no tool is named as what failed', async apiStatus => {
    expect(await failedCheck('sdk_error', apiStatus)).toEqual({
      slot: {
        failure: 'model_unavailable', result_text: "didn't finish", failed_step: null, read_areas_json: '["orders"]',
        report_text: "The model service wasn't available. This check stopped before it finished, so nothing from it was saved.\n\nRun the check again.\n\nCards from earlier checks stay on Today.",
      },
      cards: [["The 6:00 AM check didn't finish", "The model service wasn't available. It tries again by itself at 6:48 AM. Nothing from that run was saved.", 'Run the check again']],
    })
  })

  it.each([
    [400, 'input_too_long', 'The check read more than the model can take in one run.'],
    [503, 'budget_wait', 'The check waited too long for its budget.'],
  ] as const)('on a %i our own gate gave as %s: that limit is the reason, never the model service', async (apiStatus, ownLimit, reason) => {
    expect(await failedCheck('sdk_error', apiStatus, ownLimit)).toEqual({
      slot: {
        failure: ownLimit, result_text: "didn't finish", failed_step: null, read_areas_json: '["orders"]',
        report_text: `${reason} This check stopped before it finished, so nothing from it was saved.\n\nRun the check again.\n\nCards from earlier checks stay on Today.`,
      },
      cards: [["The 6:00 AM check didn't finish", `${reason} Nothing from that run was saved.`, 'Run the check again']],
    })
  })

  // No status recorded; one the spend gate gives for reasons of its own; another failure that also carries a status.
  it.each([
    ['sdk_error', undefined], ['sdk_error', 403], ['sdk_error', 404], ['sdk_error', 413], ['sdk_error', 499], ['cap_reached', 400], ['max_turns', 503],
  ])('as %s with the status %s: its own code and today\'s words', async (failure, apiStatus) => {
    expect(await failedCheck(failure, apiStatus)).toEqual({
      slot: {
        failure, result_text: "didn't finish", failed_step: 'orders', read_areas_json: '[]',
        report_text: 'This check stopped before it finished, so nothing from it was saved.\n\nIt stopped while reading orders.\n\nCards from earlier checks stay on Today.',
      },
      cards: [["The 6:00 AM check didn't finish", 'Nothing from that run was saved.', expect.stringMatching(/to check the Shopify connection$/)]],
    })
  })
})
