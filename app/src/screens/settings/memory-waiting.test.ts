// @vitest-environment jsdom
// The Memory page's waiting facts and lines. Ways it can fail, written first: the section shows for someone without
// `approveMemory`, or with nothing waiting (an empty section); it sits below the team's rules instead of above; a card
// loses its fact's text, who saved it or when; Approve or Reject runs the other decision or the wrong fact; a fact's text
// is read as anything but plain text; a Member gets a Forget on a team rule, which only an Admin may forget, or loses it on
// their own.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentData, MemoryLine, WaitingMemory } from '../../agent/types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { Memory } = await import('../Memory')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10) }
const fact = (key: string, text: string): WaitingMemory => ({ key, text, source: 'Priya told your Inhouse agent in a task', at, rev: 2, scope: 'brand', waiting: true, kind: 'memory' })
const WAITING = [fact('mem_one', 'Kestrel wants PDFs'), fact('mem_two', '**Ship** [heavy](https://example.test) orders by courier')]

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
beforeEach(() => { store.clear(); demo!.reset() })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })

const never = () => new Promise<never>(() => {})
async function page(o: { waiting?: () => Promise<WaitingMemory[]>; approve?: boolean; of?: 'team' | 'you'; memory?: AgentData['memory'] } = {}) {
  const me = agent.me()!, mine = { ...me, can: { ...me.can, approveMemory: o.approve ?? true } }
  vi.spyOn(agent, 'me').mockReturnValue(mine)
  if (o.waiting) vi.spyOn(agent, 'waitingMemory').mockImplementation(o.waiting)
  if (o.memory) { const data = { ...agent.read(), memory: o.memory }; vi.spyOn(agent, 'read').mockReturnValue(data) }
  useUi.setState({ page: 'memory', memoryOf: o.of ?? 'team', phone: false, toasts: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Memory))))
}
const list = (facts: WaitingMemory[]) => () => Promise.resolve(facts)
const headings = () => [...host.querySelectorAll('h2')].map(h => h.textContent)
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-waiting]')]
const buttons = (within: ParentNode = host) => [...within.querySelectorAll('button')]
const names = (within: ParentNode) => buttons(within).map(b => b.getAttribute('aria-label') ?? b.textContent)
const press = (name: string, within: ParentNode = document) => act(async () => { buttons(within).find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click() })
const lines = () => [...host.querySelectorAll<HTMLElement>('[data-memory-line]')]
/** The question Reject opened: its words, then Cancel and the action. */
const question = () => { const d = document.querySelector('[role=dialog]')!; return [d.querySelector('h2')!.textContent, d.querySelector('p')!.textContent, buttons(d).at(-1)!.textContent] }

it('only a changed rule shows its previous words, approver and date to an Admin', async () => {
  const line = (key: string, text: string): MemoryLine => ({ key, text, source: 'Priya told your Inhouse agent in a task', at, rev: 2, scope: 'brand' })
  const memory = { team: [{ group: 'Team', lines: [{ ...line('first', 'Monday'), previous: { text: 'Friday', approvedBy: 'Cy', at } }, line('second', 'Tuesday')] }], personal: [] }
  await page({ memory, waiting: list([]) })
  expect(lines()[0].textContent).toMatch(/Before: Friday\. Approved by Cy, Nov 20/)
  expect(lines()[1].textContent).not.toMatch(/Before|Approved by/)
  act(() => root!.unmount()); host.remove(); vi.restoreAllMocks()
  await page({ memory, approve: false })
  expect(lines()[0].textContent).toContain('Monday')
  expect(lines()[0].textContent).not.toContain('Friday')
})

it('an approver sees "Pending approval" first, one row per fact with its text, who and when, Approve and Reject', async () => {
  const review = vi.spyOn(agent, 'reviewMemory').mockImplementation(never)
  await page({ waiting: list(WAITING) })
  expect(headings()[0]).toContain('Waiting for you')
  expect(cards()[0].compareDocumentPosition(lines()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(cards().map(c => [...c.querySelectorAll('p')].map(p => p.textContent))).toEqual([
    ['New', 'Kestrel wants PDFs', 'Priya, in a task on Nov 20'],
    ['New', '**Ship** [heavy](https://example.test) orders by courier', 'Priya, in a task on Nov 20'],
  ])
  expect(host.querySelector('a')).toBeNull()
  // Each button says which rule it acts on; Reject asks first.
  expect(cards().map(names)).toEqual([
    ['Approve: Kestrel wants PDFs', 'Reject: Kestrel wants PDFs'],
    ['Approve: **Ship** [heavy](https://example.test) orders by courier', 'Reject: **Ship** [heavy](https://example.test) orders by courier'],
  ])
  await press('Approve: **Ship** [heavy](https://example.test) orders by courier')
  await press('Reject: Kestrel wants PDFs')
  expect(question()).toEqual(['Reject this rule?', "Your Inhouse agent won't use it.", 'Reject'])
  expect(review.mock.calls).toEqual([['mem_two', 2, true]])
  await press('Reject', document.querySelector('[role=dialog]')!)
  expect(review.mock.calls).toEqual([['mem_two', 2, true], ['mem_one', 2, false]])
})

it('no section with nothing waiting, for someone without approveMemory, or before the list is read', async () => {
  const refused = async () => { const { AgentError } = await import('../../agent/types'); throw new AgentError('forbidden', 'no') }
  for (const o of [{ waiting: list([]) }, { waiting: list(WAITING), approve: false }, { waiting: refused }, { waiting: never }, { waiting: list(WAITING), of: 'you' as const }]) {
    await page(o)
    expect(headings().join()).not.toContain('Waiting for you')
    expect(host.querySelector('[role=alert]')).toBeNull()
    act(() => root!.unmount()); host.remove(); vi.restoreAllMocks()
  }
})

it('a row whose decision is on its way waits (busy); the others do not', async () => {
  vi.spyOn(agent, 'reviewMemory').mockImplementation(never)
  await page({ waiting: list(WAITING) })
  await press(`Approve: ${WAITING[1].text}`)
  expect(cards().map(c => buttons(c).map(b => b.disabled))).toEqual([[false, false], [true, true]])
})

it('a failed read says so, with Retry, in the section', async () => {
  let answer = (): Promise<WaitingMemory[]> => Promise.reject(new Error('down'))
  await page({ waiting: () => answer() })
  const alert = () => host.querySelector('[role=alert]')
  expect(alert()!.textContent).toContain("Couldn't load what's waiting for you.")
  // While the read is out, Retry waits.
  let settle!: (f: WaitingMemory[]) => void
  answer = () => new Promise(r => { settle = r })
  await press('Retry')
  expect(buttons(alert()!)[0].disabled).toBe(true)
  await act(async () => settle(WAITING))
  expect(alert()).toBeNull()
  expect(cards()).toHaveLength(2)
})

it('a waiting fact with a review note shows the note before the source', async () => {
  const note = 'Has contact details'
  await page({ waiting: list([{ ...fact('mem_contact', 'Support is help@brand.example'), note }]) })
  expect(cards()[0].textContent).toContain(note)
})

it('a change shows the rule as it is now and the words it would have; a retirement says so; each asks its own question', async () => {
  const now = fact('mem_change', 'We restock on Fridays')
  await page({ waiting: list([{ ...now, proposed: 'We restock on Mondays' }, { ...now, key: 'mem_whole', proposed: 'Order more when a supplier says so' }, { ...now, key: 'mem_retire', retiring: true }]) })
  const [change, whole, retire] = cards()
  expect(cards().map(c => c.querySelector('p')!.textContent)).toEqual(['Change', 'Change', 'Forget'])
  // Marked in one sentence, and read out as both.
  expect([change.querySelector('del')!.textContent, change.querySelector('ins')!.textContent]).toEqual(['Fridays', 'Mondays'])
  expect(change.querySelector('[aria-hidden] del')).not.toBeNull()
  expect(change.textContent).toContain('Before: We restock on Fridays After: We restock on Mondays')
  // Too different to mark: both texts whole.
  expect([...whole.querySelectorAll('dd')].map(d => d.textContent)).toEqual(['We restock on Fridays', 'Order more when a supplier says so'])
  expect(retire.querySelector('del')!.textContent).toBe('We restock on Fridays')
  expect([names(change), names(retire)]).toEqual([
    ['Approve: Change to: We restock on Mondays', 'Reject: Change to: We restock on Mondays'],
    ['Forget it: We restock on Fridays', 'Keep it: We restock on Fridays'],
  ])
  await press('Reject: Change to: We restock on Mondays')
  expect(question()).toEqual(['Reject this change?', 'The rule stays as it is now.', 'Reject'])
  await press('Cancel')
  await press('Keep it: We restock on Fridays')
  expect(question()).toEqual(['Keep this rule?', 'Your Inhouse agent will go on using it.', 'Keep it'])
})

it('a row whose words changed since the page opened says so first, and its buttons send the revision it was opened at', async () => {
  const review = vi.spyOn(agent, 'reviewMemory').mockImplementation(never)
  let changed!: () => void
  vi.spyOn(agent, 'onChanged').mockImplementation((_lists, listener) => { changed = listener; return () => {} })
  const old = { ...fact('mem_change', 'We restock on Fridays'), proposed: 'We restock on Sundays' }
  let facts = [old]
  await page({ waiting: () => Promise.resolve(facts) })
  await press('Reject: Change to: We restock on Sundays')
  facts = [{ ...old, rev: 3, proposed: 'We restock on Mondays' }]
  await act(async () => changed())
  expect(cards()[0].textContent).toContain('Changed since you opened this')
  // The question was asked on the old words: it sends what they were.
  await press('Reject', document.querySelector('[role=dialog]')!)
  expect(review.mock.calls).toEqual([['mem_change', 2, false]])
})

it('a change an admin approves here lights up once in the list; a retirement and a rejection light nothing', async () => {
  const flashed = () => lines().filter(l => l.classList.contains('memory-flash')).map(l => l.querySelector('p')!.textContent)
  await page()
  await press('Forget it: The Amazon rate card was last updated on Sep 30.')
  expect(flashed()).toEqual([])
  await press('Approve: Change to: Reorder when a product has under 28 days of stock.')
  expect(flashed()).toEqual(['Reorder when a product has under 28 days of stock.'])
  // jsdom has no AnimationEvent, so React listens for the prefixed name.
  await act(async () => { lines()[0].dispatchEvent(new Event('webkitAnimationEnd', { bubbles: true })) })
  expect(flashed()).toEqual([])
})

it('the page says when a team rule counts, and has no switch for it', async () => {
  await page({ waiting: list([]) })
  expect(host.textContent).toContain("These apply to the whole team's tasks. A new one, or a change, counts once an admin approves it.")
  expect(host.querySelector('[role=switch]')).toBeNull()
})

it('the demo page: no waiting section, then the memories as one list, who and when beside each, and how memory works', async () => {
  await page({ waiting: list([]) })
  expect(headings()).toEqual(['Shared with everyone', 'How it works'])
  expect(lines().map(l => l.children[1].textContent)).toEqual(['Sam, Nov 9', 'Priya, Nov 7', 'Leo, Nov 5', 'Sam, Nov 4', 'Dana, Nov 3', 'Sam, Nov 3', 'Setup, Nov 2', 'Setup, Nov 2'])
  expect(lines()[1].textContent).toContain('Before: Any order is late after 3 working days. Approved by Sam, Nov 7')
  act(() => root!.unmount()); host.remove(); vi.restoreAllMocks()
  await page({ of: 'you' })
  expect(lines().map(l => l.children[1].textContent)).toEqual(['You, Nov 12', 'From your tasks, Nov 8', 'From your tasks, Nov 6', 'You, Nov 3'])
})

it('every group shows in one list without headings, newest first', async () => {
  const line = (key: string, ms?: number): MemoryLine => ({ key, text: key, source: 'Added during setup', rev: 1, ...(ms === undefined ? {} : { at: { iso: new Date(ms).toISOString(), ms } }) })
  await page({ waiting: list([]), memory: { team: [{ group: 'Suppliers', lines: [line('setup'), line('older', at.ms - 1000)] }, { group: 'Customers', lines: [line('newer', at.ms)] }], personal: [] } })
  expect(headings()).toEqual(['Shared with everyone', 'How it works'])
  expect(lines().map(l => l.querySelector('p')!.textContent)).toEqual(['newer', 'older', 'setup'])
})

it("Forget on a team rule is an Admin's; a person's own is always theirs", async () => {
  const forgets = async (of: 'team' | 'you', approve: boolean) => {
    await page({ of, approve, waiting: list([]) })
    const offered = lines().map(l => names(l).some(n => n!.startsWith('Forget: ')))
    expect(offered.length).toBeGreaterThan(0)
    act(() => root!.unmount()); host.remove(); vi.restoreAllMocks()
    return [...new Set(offered)]
  }
  expect(await forgets('team', false)).toEqual([false])
  expect(await forgets('team', true)).toEqual([true])
  expect(await forgets('you', false)).toEqual([true])
})

it('changing a line opens a task with its words; with learning off nothing about the person is offered but Forget', async () => {
  const newChat = vi.fn()
  useUi.setState({ newChat })
  await page({ of: 'you' })
  const [first] = lines(), text = first.firstElementChild!.textContent!
  await press(`Change in a task: ${text}`)
  await press('addAdd in a task')
  expect(newChat.mock.calls).toEqual([[`Change what you remember from "${text}" to `], ['Remember that I ']])
  await act(async () => { host.querySelector<HTMLElement>('[role=switch]')!.click() })
  expect(host.textContent).toContain('Off. Inhouse saves nothing new about you.')
  expect(names(host).filter(n => /^(Change|addAdd|Remember)/.test(n!))).toEqual([])
  expect(names(lines()[0])).toEqual([`Forget: ${text}`])
})

it('a rule approved past the first fifteen shows, and lights up', async () => {
  const line = (i: number): MemoryLine => ({ key: `mem_${i}`, text: `Rule ${i}`, source: 'Priya told your Inhouse agent in a task', at: { ...at, ms: at.ms - i * 1000 }, rev: 2, scope: 'brand' })
  const memory = { team: [{ group: 'Team', lines: Array.from({ length: 20 }, (_, i) => line(i)) }], personal: [] }
  vi.spyOn(agent, 'reviewMemory').mockResolvedValue()
  vi.spyOn(agent, 'refreshMemory').mockResolvedValue()
  await page({ memory, waiting: vi.fn().mockResolvedValueOnce([fact('mem_17', 'Rule 17')]).mockResolvedValue([]) })
  expect(lines()).toHaveLength(15)
  await press('Approve: Rule 17', cards()[0])
  const approved = lines().find(l => l.textContent!.startsWith('Rule 17'))
  expect(approved?.classList.contains('memory-flash')).toBe(true)
  // It stays once the flash is over.
  await act(async () => { approved!.dispatchEvent(new Event('animationend', { bubbles: true })) })
  expect(lines()).toContain(approved)
})
