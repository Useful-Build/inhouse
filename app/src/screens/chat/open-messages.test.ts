// What the open chat shows of a team rule proposed more than once: Stop then Retry keeps the stopped turn's card and the new
// turn sends the same proposal, so two cards with Approve and Reject would show for one rule.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { ChatMessage, MessagePart } from '../../agent/types'
import { askedAgain } from './bubbles'

const ui = vi.hoisted(() => ({ history: {}, extras: [] as unknown[], hidden: {} as Record<string, true> }))
vi.mock('../../state/store', () => ({ useCtx: () => ({ data: {} }), useUi: (pick: (s: typeof ui) => unknown) => pick(ui), openChatKey: () => null }))
const { useOpenChatMessages } = await import('./open-messages')

/** The ids the thread draws once `hide` is hidden. */
function shown(ms: ChatMessage[], hide: string[] = []): string[] {
  let ids: string[] = []
  ui.extras = ms
  ui.hidden = Object.fromEntries(hide.map(id => [id, true as const]))
  const Probe = () => { ids = useOpenChatMessages().map(m => m.id); return null }
  renderToStaticMarkup(createElement(Probe))
  return ids
}
const part = (id: string, p: MessagePart): ChatMessage => ({ id, role: 'agent', part: p, trace: id.split('.')[0]! })
const rule = (id: string, o: object = {}) => part(id, { type: 'memory', rule: { key: 'mem_a', rev: 1, text: 'We restock on Fridays', ...o } })
const turn = (t: string, end: ChatMessage[] = []): ChatMessage[] => [{ id: `${t}.u`, role: 'user', text: 'Remember that' }, part(`${t}.0`, { type: 'text', text: 'Proposed.' }), rule(`${t}.1`), ...end]
const stopped = turn('t1', [{ id: 't1.x', role: 'event', text: 'You stopped your Inhouse agent.' }])

test('Stop then Retry ends with the new turn and its one card; with no new proposal the stopped one stays', () => {
  const hide = askedAgain(stopped)
  expect(shown([...stopped, ...turn('t2')], hide)).toEqual(['t2.u', 't2.0', 't2.1'])
  expect(shown([...stopped, ...turn('t2').slice(0, 2)], hide)).toEqual(['t1.1', 't2.u', 't2.0'])
})

test('Regenerate ends with one card, and the stopped one is back when a third answer proposes nothing', () => {
  const [first, second, third] = [turn('t1'), turn('t2'), turn('t3').slice(0, 2)]
  expect(shown([...first, ...second], first.map(m => m.id))).toEqual(['t2.u', 't2.0', 't2.1'])
  expect(shown([...stopped, ...second, ...third], [...askedAgain(stopped), ...second.map(m => m.id)])).toEqual(['t1.1', 't3.u', 't3.0'])
})

test('other words for the rule, or another rule, keep their own cards', () => {
  expect(shown([rule('t1.0'), rule('t2.0', { rev: 2 }), rule('t3.0', { key: 'mem_b' })])).toEqual(['t1.0', 't2.0', 't3.0'])
})
