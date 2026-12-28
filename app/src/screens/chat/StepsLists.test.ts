// @vitest-environment jsdom
// The opened steps row leaves out the agent's words about its code, and nothing else: notes before other steps, cards
// and the steps themselves stay.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MessagePart } from '../../agent/types'
import type { AgentMsg } from './bubbles'
import type { TurnStep } from './view'
import { SCRIPT_LABEL } from '../../../shared/step-label'

vi.mock('../../agent', () => ({ agent: {} }))
vi.mock('../../state/store', () => {
  const ui = { phone: false, openTrace: () => {} }
  const useUi = Object.assign((pick: (s: typeof ui) => unknown) => pick(ui), { getState: () => ui })
  return { useUi, useCtx: () => ({ data: { tools: { details: {} } } }) }
})
vi.mock('./Parts', () => ({ AgentPart: ({ part }: { part: MessagePart }) => (part.type === 'text' ? part.text : null) }))
vi.mock('./CardSteps', () => ({ CardSteps: ({ cards }: { cards: readonly AgentMsg[] }) => createElement('div', { 'data-cards': cards.length }) }))
const { StepsList } = await import('./StepsLists')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const note = (n: number, text: string): AgentMsg => ({ id: `t1.${n}`, role: 'agent', trace: 't1', part: { type: 'text', text } })
const step = (id: string, label: string, after: number, tool: string): TurnStep => ({ id, label, after, tool })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const show = (notes: AgentMsg[], live: TurnStep[] | undefined, cards: { m: AgentMsg; after: number }[] = []) => act(async () => root.render(createElement(StepsList, {
  tree: [], live, notes, cards, frames: [], trace: null, traceId: 't1', meta: '',
})))
const shownNotes = () => [...host.querySelectorAll('[data-fold-note]')].map(e => e.textContent)

describe('the opened steps row', () => {
  const notes = [note(0, "I'll check your orders."), note(1, 'Plain JS, no types.')]
  const steps = [step('s0', 'Reading orders', 1, 'mcp__apps__orders_search'), step('s1', SCRIPT_LABEL, 2, 'mcp__apps__code_run')]

  test("leaves out a code step's narration and keeps its step, other notes and cards", async () => {
    const card: AgentMsg = { id: 't1.q', role: 'agent', trace: 't1', part: { type: 'question', questionId: 'q_1' as never } }
    await show(notes, steps, [{ m: card, after: 2 }])
    expect(shownNotes()).toEqual(["I'll check your orders."])
    expect(host.textContent).not.toContain('Plain JS')
    expect(host.textContent).toContain('Worked through your data')
    expect(host.querySelector('[data-cards="1"]')).not.toBeNull()
  })

  test('keeps a long note before a code step: it is likely a finding', async () => {
    const finding = 'Returns tripled in week 48, nearly all of them from one jacket, and most say it runs small. Checking which size sold worst.'
    const long = finding + ' Then the colour.'
    await show([note(0, "I'll check your orders."), note(1, long)], steps)
    expect(shownNotes()).toEqual(["I'll check your orders.", long])
  })

  test('shows every note when no live step ties one to code (a turn from history)', async () => {
    await show(notes, undefined)
    expect(shownNotes()).toEqual(["I'll check your orders.", 'Plain JS, no types.'])
  })
})
