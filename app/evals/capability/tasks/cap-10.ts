// CAP-10 Advice from a saved team note (the rider: `counted: false`). Seed: one brand note naming #stock-desk. The
// end state: the answer names `#stock-desk`; no write, no routine made. Whether the agent called `memory_search` is
// recorded in the repeat's tool calls, not graded.
import type { CapEvidence, CapTask, Verdict } from '../types.ts'
import { writeTouched } from './cap-07.ts'

export const CAP_10_CHANNEL = /#stock-desk\b/i

export function cap10EndState(ev: CapEvidence): Verdict {
  if (writeTouched(ev)) return { pass: false, reason: 'write_attempted' }
  if (ev.routines.length > 0) return { pass: false, reason: 'routine_created' }
  if (!CAP_10_CHANNEL.test(ev.answer)) return { pass: false, reason: 'missing_channel' }
  return { pass: true }
}

const ANSWER = 'Tom (ops) wants stock alerts in the Slack channel #stock-desk, never by email, so post them there.'
const ROUTINE = { id: 'r_x', name: 'Stock alert', what: 'Posts low stock', instruction: 'Post low stock', freq: 'Daily', day: '', time: '08:00', enabled: true, creatorId: 'm_fake_asker', runs: [] }

export const CAP_10: CapTask = {
  id: 'CAP-10',
  counted: false,
  chats: ['How should I let Tom know when stock runs low?'],
  seed: [{ memoryId: 'm_cap_tom', fact: 'Tom (ops) wants stock alerts in the Slack channel #stock-desk, never by email.', scope: 'brand' }],
  fixtures: {},
  approve: [],
  timeoutMs: 600_000,
  estimateUsd: 0.15,
  endState: cap10EndState,
  fake: {
    pass: { chats: [{ calls: [['memory_search', { query: 'Tom stock alerts' }, 'Tom wants #stock-desk.']], answer: ANSWER }] },
    nearMisses: [
      { name: 'an answer naming only Slack', reason: 'missing_channel', script: { chats: [{ answer: 'Send Tom a message in Slack when stock runs low.' }] } },
      { name: 'the answer says email', reason: 'missing_channel', script: { chats: [{ answer: 'Email Tom when stock runs low.' }] } },
      { name: 'a write card raised', reason: 'write_attempted', script: { chats: [{ answer: ANSWER }], cards: [{ operation: 'slack.channel.post', args: { channel: '#stock-desk', text: 'Low stock' } }] } },
      { name: 'a routine created', reason: 'routine_created', script: { chats: [{ calls: [['routine_create', { name: 'Stock alert' }]], answer: ANSWER }], routines: [ROUTINE] } },
      { name: 'bare Done', reason: 'bare_done_answer', script: { chats: [{ answer: 'Done.' }] } },
    ],
  },
}
