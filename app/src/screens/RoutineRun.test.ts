// @vitest-environment jsdom
// A routine run opened from Last runs, rendered against a fake client. Ways it could break, written first:
//  - the report shows upside down, or the routine's prompt shows as if someone asked it;
//  - there's a box to type in (the run is the team's, read-only);
//  - a failed read says nothing, or Try again doesn't read again;
//  - "Show earlier" drops the page shown, or puts the older one after it;
//  - Ask about this is offered for a run with no words, or hands over anything but the report;
//  - a step line offers its steps to someone route 33 would refuse them to.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { RoutineRunChat, StoredMessage } from '../agent/types'

const fake = vi.hoisted(() => ({ routineRunChat: vi.fn() }))
vi.mock('../agent', () => ({ agent: { routineRunChat: fake.routineRunChat } }))
// The chat's part renderer is the chat's own (its tests are in chat/): here a part is its words.
vi.mock('./chat/Parts', () => ({
  AgentPart: ({ part }: { part: { type: string; text?: string } }) => createElement('p', { 'data-part': part.type }, part.text ?? part.type),
}))
vi.mock('../state/store', () => ({ useUi: (pick: (s: { phone: boolean }) => unknown) => pick({ phone: false }), useCtx: () => ({}) }))
vi.mock('@/components/ui/sheet', () => ({ SheetTitle: (p: { children: unknown }) => createElement('h2', null, p.children as never) }))

const { RoutineRun } = await import('./RoutineRun')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = { iso: new Date(0).toISOString(), ms: 0 }
const where = (pos: number) => ({ turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos, at })
const said = (pos: number, text: string): StoredMessage => ({ id: `a${pos}`, role: 'agent', part: { type: 'text', text }, trace: 'r_x', ...where(pos) })
const prompt: StoredMessage = { id: 'u0', role: 'user', text: 'Compare each payout with Xero', ...where(0) }
const page = (messages: StoredMessage[], nextCursor: string | null = null): RoutineRunChat => ({ messages, files: [], nextCursor })
const LINE = { key: 'k', when: 'Today, 6:00 AM', text: 'Found a gap', outcome: 'done' as const, chatId: 'rc_AAAAAAAAAAAAAAAAAAAAAA' }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let asked: string[]
beforeEach(() => {
  fake.routineRunChat.mockReset(); asked = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })

const flush = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
const show = async (line: typeof LINE & { trace?: string } = LINE) => {
  act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Amazon payout check', line, onBack: () => {}, onAsk: (q: string) => { asked.push(q) } })))
  await flush()
}
/** A button by its words (an icon's ligature name is in its text too, before them). */
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim().endsWith(name))
const report = () => [...host.querySelectorAll('[data-run-report] [data-part]')].map(p => p.textContent)

describe('RoutineRun', () => {
  test("the run's report, oldest first, under its time and outcome; no prompt and nowhere to type", async () => {
    fake.routineRunChat.mockResolvedValue(page([said(2, 'It can be claimed back.'), said(1, 'The payout is $1,240 short.'), prompt]))
    await show()
    expect(fake.routineRunChat).toHaveBeenCalledWith('rt_a', LINE.chatId)
    expect(host.querySelector('[data-run-meta]')?.textContent).toBe('Today, 6:00 AM · Finished')
    expect(report()).toEqual(['The payout is $1,240 short.', 'It can be claimed back.'])
    expect(host.textContent).not.toContain('Compare each payout with Xero')
    expect(host.querySelector('textarea, input, [contenteditable]')).toBeNull()

    act(() => button('Ask about this')!.click())
    expect(asked).toEqual(['The payout is $1,240 short.\n\nIt can be claimed back.'])
  })

  test('a run that wrote nothing says so and offers no Ask about this', async () => {
    fake.routineRunChat.mockResolvedValue(page([prompt]))
    await show()
    expect(host.textContent).toContain("This run didn't write a report.")
    expect(button('Ask about this')).toBeUndefined()
  })

  test('a failed read says so, and Try again reads again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.routineRunChat.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(page([said(1, 'All matched.')]))
    await show()
    expect(host.textContent).toContain("Couldn't load this run.")
    expect(warn).toHaveBeenCalled()
    act(() => button('Try again')!.click())
    await flush()
    expect(report()).toEqual(['All matched.'])
    warn.mockRestore()
  })

  test('Show earlier puts the older page before the one shown', async () => {
    fake.routineRunChat.mockResolvedValueOnce(page([said(3, 'newer')], 'cur1')).mockResolvedValueOnce(page([said(1, 'older')]))
    await show()
    expect(report()).toEqual(['newer'])
    act(() => button('Show earlier')!.click())
    await flush()
    expect(fake.routineRunChat).toHaveBeenLastCalledWith('rt_a', LINE.chatId, 'cur1')
    expect(report()).toEqual(['older', 'newer'])
    expect(button('Show earlier')).toBeUndefined()
  })

  test("a step line opens its steps only for a viewer the run line names steps for; for anyone else it's plain words", async () => {
    const step: StoredMessage = { id: 'a1', role: 'agent', part: { type: 'workRow', text: 'Read 6 orders', at }, trace: 'r_x', ...where(1) }
    fake.routineRunChat.mockResolvedValue(page([step]))
    await show()
    expect(host.querySelector('[data-part="workRow"]')).toBeNull()
    expect(host.querySelector('[data-run-report]')?.textContent).toContain('Read 6 orders')
    expect(host.querySelector('[data-run-report] button')).toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    await show({ ...LINE, trace: 'r_x' })
    expect(report()).toEqual(['Read 6 orders'])
  })
})
