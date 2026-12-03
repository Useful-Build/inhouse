import { expect, test } from 'vitest'
import type { ChatEvent } from '../../../shared/contract/runs'
import { emptyView, reduce } from './view'
const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }
const T = 't_Aaaaaaaaaaaaaaaaaaaaaa', T2 = 't_Bbbbbbbbbbbbbbbbbbbbbb'
const q = (turnId: string, priority: 'now' | 'next'): ChatEvent => ({ type: 'turn.queued', turnId, messageId: `${turnId}.u`, text: `asked ${turnId}`, attachments: [], priority, by: 'm_sam' })
test('Send now: the message that interrupted the live turn is starting, not a chip (W1 on the interrupt path)', () => {
  const events: ChatEvent[] = [q(T, 'next'), { type: 'turn.started', turnId: T, model: 'sonnet' }, q(T2, 'now'), { type: 'turn.finished', turnId: T, outcome: 'interrupted' }]
  const v = events.reduce((acc, e) => reduce(acc, e, AT), emptyView())
  console.log(JSON.stringify({ starting: v.starting, pendingEnd: v.pendingEnd?.turnId, queued: v.queued.map(x => x.turnId) }))
  expect(v.queued.filter(x => x.turnId !== v.starting).map(x => x.turnId), 'chips above the composer during the start-up').toEqual([])
})
