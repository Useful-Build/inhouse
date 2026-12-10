// A turn's timing record on the per-PR deployment (`needsContainer()`): a turn the runner ended carries `timing` on its
// `turn.finished` frame, numbers only. Plays the scripted model's `write-output` scenario (one Bash call, then the
// answer), so the record has a tool call and two model calls. No real model is called.
// Oracles, from the speed plan's P0 and the record's schema (shared/contract/runs.ts `TurnTimingSchema`), not from a
// record captured first:
//   - the record parses, carries the runner's half (`container`), and its marks keep the run's order;
//   - the tool call has a length, and each model call its checks;
//   - the start steps and the runner's run account for at least 90% of the turn: `unaccounted_ms` is at most a tenth of
//     `turn_ms`, and never spread over the parts.
// The record is attached to the report (`timing.json`) and printed to the run's log, so a run's numbers can be read
// without the traces.
import { expect, test } from '@playwright/test'
import { TurnTimingSchema } from '../../shared/contract/runs.ts'
import { actor } from './kit.ts'
import { Tab, createChat, needsContainer, send } from './chat-kit.ts'

const dana = actor('memberA')

test('a turn the runner ended carries its timing record, and its parts account for at least 90% of the turn', { tag: '@remote' }, async ({ request }) => {
  // A cold container start comes first: longer than the api project's 60 s cap.
  test.setTimeout(240_000)
  needsContainer()
  const chat = await createChat(request, dana)
  const tab = await Tab.open(dana)
  const sent = await send(request, dana, chat, 'scenario:write-output make the table')
  tab.attach(sent.runId, 0)
  await tab.until(() => tab.turnFinished(sent.turnId), 'the turn to finish', 200_000)
  const end = tab.frames(sent.runId).find(f => f.event.type === 'turn.finished' && f.event.turnId === sent.turnId)!.event
  expect(end.outcome).toBe('done')
  const timing = TurnTimingSchema.parse(end.timing)
  await test.info().attach('timing.json', { body: JSON.stringify(timing, null, 2), contentType: 'application/json' })
  // Also in the run's log: the sandbox workflow keeps no report artifact. Numbers only.
  console.log(`timing record: ${JSON.stringify(timing)}`)

  const c = timing.container!
  expect(c).toBeDefined()
  // `first_request` is left out: it's `mcp_ready` plus the SDK's own number, not a reading of its own.
  const order = ['user', 'skills_write', 'spawn', 'restore', 'sdk_init', 'mcp_ready', 'first_text', 'result', 'save', 'end'] as const
  const marks = order.map(m => c.marks[m])
  expect(marks.every(m => m !== undefined), JSON.stringify(c.marks)).toBe(true)
  expect(marks).toEqual([...marks].sort((a, b) => a! - b!))
  expect(c.tools).toHaveLength(1)
  expect(c.tools[0]!.ms).not.toBeNull()
  expect(timing.model_calls.length).toBeGreaterThanOrEqual(2)
  expect(timing.start.place_ms).toBeDefined()
  expect(Math.abs(timing.unaccounted_ms), JSON.stringify(timing)).toBeLessThanOrEqual(timing.turn_ms / 10)
  tab.close()
})
