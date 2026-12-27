// @vitest-environment jsdom
// The card of a team rule the agent proposed. Ways it can fail, written first:
//  1. a Member gets a button, or an Admin gets none; a change shows only its new words, or the new before the old;
//  2. a press sends another revision than the one whose words show, or two presses send two decisions;
//  3. a decided proposal keeps its buttons: after a press here, a decision elsewhere, or a reload;
//  4. a proposal that moved is approved by a press on its old words, or the card hides what waits now;
//  5. a settled card reads its state again on every change of the team's memory; the words lose their line breaks;
//  6. an old read answering late brings the buttons back; a failed read leaves buttons nobody checked;
//  7. a standing the client already holds is drawn only after a read, so the card grows under a thread already placed.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ProposalStanding, ProposedRule } from '../../agent/types'

const fake = vi.hoisted(() => ({
  memoryProposal: vi.fn(), memoryStandingNow: vi.fn(), reviewMemory: vi.fn(), changed: new Set<() => void>(), opened: [] as string[], admin: true,
}))
vi.mock('../../agent', () => ({ agent: {
  memoryProposal: fake.memoryProposal, memoryStandingNow: fake.memoryStandingNow, reviewMemory: fake.reviewMemory, me: () => ({ can: { approveMemory: fake.admin } }),
  onChanged: (lists: string[], l: () => void) => { if (lists.includes('memory')) fake.changed.add(l); return () => { fake.changed.delete(l) } },
} }))
vi.mock('../../state/store', () => {
  const ui = { openSettings: (tab: string) => { fake.opened.push(tab) } }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui), useAgentData: () => ({}) }
})
const { MemoryCard } = await import('./MemoryCard')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const KEY = 'mem_AAAAAAAAAAAAAAAAAAAAAA'
const OLD = 'Reorder under 21 days.', NEW = 'Reorder under 28 days.'
const change: ProposedRule = { key: KEY, rev: 3, text: NEW, was: OLD }
const line = (o: object = {}) => ({ key: KEY, text: OLD, source: 'Sam told your Inhouse agent in a task', rev: 3, scope: 'brand' as const, waiting: true as const, kind: 'memory' as const, proposed: NEW, ...o })
const waits: ProposalStanding = { state: 'waiting', now: line() }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.memoryProposal.mockReset().mockResolvedValue(waits); fake.memoryStandingNow.mockReset(); fake.reviewMemory.mockReset().mockResolvedValue(undefined)
  fake.changed.clear(); fake.opened = []; fake.admin = true
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
const show = (rule: ProposedRule = change) => act(async () => root.render(createElement(MemoryCard, { rule })))
const buttons = () => [...host.querySelectorAll('button')].map(b => b.textContent)
const press = (label: string) => act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click() })
const state = () => host.querySelector('[data-rule-card]')?.getAttribute('data-rule-card')
const all = (sel: string) => [...host.querySelectorAll(sel)].map(e => e.textContent)
const elsewhere = () => act(async () => { fake.changed.forEach(l => l()) })

describe('what waits', () => {
  test('an Admin reads the old words, then the new, with Approve and Reject', async () => {
    await show()
    expect(fake.memoryProposal).toHaveBeenCalledWith(KEY, 3)
    expect(all('dt, dd')).toEqual(['Now', OLD, 'Change to', NEW])
    expect(buttons()).toEqual(['Approve', 'Reject'])
    expect(host.textContent).toContain('Waiting for your approval')
  })
  test('a Member reads the same words and that it waits for an admin, with no button', async () => {
    fake.admin = false
    fake.memoryProposal.mockResolvedValue({ state: 'waiting' })
    await show()
    expect(all('dt, dd')).toEqual(['Now', OLD, 'Change to', NEW])
    expect(host.textContent).toContain('Waiting for an admin')
    expect(buttons()).toEqual([])
  })
  test('a new rule shows its words alone; a retirement says that is what it is', async () => {
    fake.memoryProposal.mockResolvedValue({ state: 'waiting', now: line({ proposed: undefined, text: NEW }) })
    await show({ key: KEY, rev: 3, text: NEW })
    expect([all('h3'), all('[data-rule-text]'), all('[data-rule-was]')]).toEqual([['New team rule'], [NEW], []])
    await show({ key: KEY, rev: 3, text: OLD, retiring: true })
    expect([all('h3'), all('[data-rule-text]')]).toEqual([['Retire a team rule'], [OLD]])
  })
  test('the words keep their line breaks, the old ones and the new', async () => {
    await show({ ...change, was: 'Reorder:\n- packs', text: 'Reorder:\n- packs\n- tents' })
    const words = [...host.querySelectorAll('[data-rule-was], [data-rule-text]')]
    expect(words.map(e => [e.textContent, e.classList.contains('whitespace-pre-wrap')])).toEqual([['Reorder:\n- packs', true], ['Reorder:\n- packs\n- tents', true]])
  })
  test("the server's note about the words shows beside them", async () => {
    fake.memoryProposal.mockResolvedValue({ state: 'waiting', now: line({ note: 'Has contact details.' }) })
    await show()
    expect(all('[data-rule-note]')).toEqual(['Has contact details.'])
  })
})

describe('a decision', () => {
  test.each([['Approve', true, 'approved'], ['Reject', false, 'rejected']] as const)('%s sends the revision whose words show, once, and the card shows the outcome with no buttons', async (label, approved, end) => {
    await show()
    let land = () => {}
    fake.reviewMemory.mockReturnValue(new Promise<void>(r => { land = r }))
    await press(label)
    await press(label)
    expect(fake.reviewMemory.mock.calls).toEqual([[KEY, 3, approved]])
    fake.memoryProposal.mockResolvedValue({ state: end })
    await act(async () => { land() })
    expect(state()).toBe(end)
    expect(buttons()).toEqual([])
  })
  test('made elsewhere, it shows here without a press', async () => {
    await show()
    fake.memoryProposal.mockResolvedValue({ state: 'approved' })
    await elsewhere()
    expect([state(), buttons()]).toEqual(['approved', []])
  })
  test.each(['approved', 'rejected', 'removed', 'withdrawn', 'replaced'] as const)('%s for good, the card makes no further read when the team memory changes', async end => {
    fake.memoryProposal.mockResolvedValue({ state: end })
    await show()
    await elsewhere()
    await elsewhere()
    expect([state(), fake.memoryProposal.mock.calls.length]).toEqual([end, 1])
  })
  test("changed since, an Admin's card still follows what waits", async () => {
    fake.memoryProposal.mockResolvedValue({ state: 'replaced', now: line({ rev: 4, proposed: 'Reorder under 30 days.' }) })
    await show()
    fake.memoryProposal.mockResolvedValue({ state: 'replaced' })
    await elsewhere()
    expect([state(), fake.memoryProposal.mock.calls.length]).toEqual(['replaced', 2])
  })
  test('a read that left before it and answers after it never brings the buttons back', async () => {
    await show()
    let answerLate: (s: ProposalStanding) => void = () => {}
    fake.memoryProposal.mockReturnValueOnce(new Promise<ProposalStanding>(r => { answerLate = r }))
    await elsewhere()
    fake.memoryProposal.mockResolvedValue({ state: 'rejected' })
    await press('Reject')
    await act(async () => { answerLate(waits) })
    expect([state(), buttons()]).toEqual(['rejected', []])
  })
})

test('a proposal that moved before the press: nothing of it can be approved, the words that wait now show, and Team memory opens for them', async () => {
  await show()
  const NEWER = 'Reorder under 30 days.'
  fake.reviewMemory.mockRejectedValue(new Error('conflict'))
  fake.memoryProposal.mockResolvedValue({ state: 'replaced', now: line({ rev: 4, proposed: NEWER }) })
  await press('Approve')
  expect(state()).toBe('changed')
  expect(all('[data-rule-newer] dd')).toEqual([OLD, NEWER])
  expect(buttons()).toEqual(['Open team memory'])
  await press('Open team memory')
  expect(fake.opened).toEqual(['team-memory'])
  expect(fake.reviewMemory).toHaveBeenCalledTimes(1)
})

test('replaced, with nothing this person may read waiting: it says so, with no button', async () => {
  fake.memoryProposal.mockResolvedValue({ state: 'replaced' })
  await show()
  expect([state(), buttons()]).toEqual(['replaced', []])
  expect(host.textContent).toContain('A newer proposal replaced this one.')
})

test('a read that fails takes the buttons away and offers another try, which brings them back', async () => {
  fake.memoryProposal.mockRejectedValueOnce(new Error('offline'))
  await show()
  expect(buttons()).toEqual(['Try again'])
  await press('Try again')
  expect(buttons()).toEqual(['Approve', 'Reject'])
})

test('the first Admin draw reserves the answers and caption without allowing a decision', async () => {
  let finish!: (value: ProposalStanding) => void
  fake.memoryProposal.mockReturnValue(new Promise<ProposalStanding>(resolve => { finish = resolve }))
  await show()
  expect(state()).toBe('loading')
  expect(all('button:disabled')).toEqual(['Approve', 'Reject'])
  const caption = host.querySelector('[data-card-answer-captions]')
  expect(caption).not.toBeNull()
  await act(async () => finish(waits))
  expect(host.querySelector('[data-card-answer-captions]')).toBe(caption)
  expect(all('button:enabled')).toEqual(['Approve', 'Reject'])
})

test('a standing the client already holds is in the first draw, buttons and all', async () => {
  fake.memoryStandingNow.mockReturnValue(waits)
  fake.memoryProposal.mockReturnValue(new Promise(() => {}))
  await show()
  expect(state()).toBe('waiting')
  expect(buttons()).toEqual(['Approve', 'Reject'])
})
