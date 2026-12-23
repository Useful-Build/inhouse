// @vitest-environment jsdom
// Today on a computer, over the app's real store and the demo's real agent: what the switch, Undo and the list do to each
// other, which the pure tests of each part can't see. Ways it could break, written first:
//  - a handled card isn't in Handled today, or bringing it back doesn't put it in To do;
//  - Undo stops after one card, or the keys also undo while someone types;
//  - undoing a row of the day's list loses the list, or "Show it" shows nothing;
//  - opening the composer marks a card asked, or sending its question doesn't;
//  - the header names a sum no card has, or puts words in its place;
//  - a card restored without its words stays attached when Today can't load, leaving its question unsendable;
//  - a member gets an admin's button.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Scenario } from '../../agent/types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../agent')
const { scenesReady } = await import('../../agent/mock-data')
const { useUi } = await import('../../state/store')
const { useTodayVisit } = await import('../../state/today-visit')
const { Today } = await import('../Today')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const close = () => { act(() => root?.unmount()); root = null; host?.remove() }
afterEach(() => { close(); vi.restoreAllMocks() })
beforeEach(() => {
  store.clear()
  demo!.reset()
  useTodayVisit.setState({ acts: [], back: {}, stay: false, asked: {} })
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve)) })
async function open(scenario?: Scenario, viewAs: 'admin' | 'member' = 'admin') {
  if (scenario) { await scenesReady; act(() => demo!.setDemo({ scenario, viewAs })) }
  act(() => useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, chatId: null }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Today))))
  // The scenes load on demand.
  await act(async () => { await import('./scenes/Body') })
  await flush()
}
const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel)
const all = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)]
const button = (name: string | RegExp, within: ParentNode = host) => {
  const b = [...within.querySelectorAll<HTMLButtonElement>('button')].find(x => { const n = x.getAttribute('aria-label') ?? [...x.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join(''); return typeof name === 'string' ? n === name : name.test(n) })
  if (!b) throw new Error(`No button ${String(name)}`)
  return b
}
const press = async (name: string | RegExp, within?: ParentNode) => { await act(async () => button(name, within).click()); await flush() }
const front = () => q('article[data-front]')?.getAttribute('aria-label')
const counts = () => all('[role=tab]').map(t => t.textContent)
const key = (init: KeyboardEventInit, on: EventTarget = document.body) => act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, metaKey: false, key: 'z', ...init })) })

const DISPUTE = 'A chargeback is due in 2 days'
const UNSHIPPED = 'Paid orders still not shipped'

describe('To do and Handled today', () => {
  test('a handled card moves to Handled today, wears its stamp there, and comes back to To do', async () => {
    await open('Busy morning')
    expect(counts()).toEqual(['To do6', 'Handled today0'])
    expect(button(/^Handled today/).disabled).toBe(true)
    await press('Done')
    expect(q('article[data-front] [data-fresh]')?.dataset.fresh).toBe('up')
    await press('Tomorrow')
    expect(counts()).toEqual(['To do4', 'Handled today2'])
    await press(/^Handled today/)
    expect(front()).toBe(UNSHIPPED)
    expect(q('article[data-front] [data-band-chip]')?.textContent).toBe('BACK TOMORROW')
    expect(q('[data-dock-note]')?.textContent).toMatch(/^Snoozed at \d{1,2}:\d\d\s[AP]M$/)
    // The stamp stands alone: NEW and MOVED UP are for cards still to do.
    expect(all('[data-fresh]')).toHaveLength(0)
    await press('Bring back to To do')
    expect(front()).toBe(DISPUTE)
    expect(q('[data-ring-hint]')?.textContent).toBe('1 of 1 handled. Bring any of them back to To do.')
    await press('Bring back to To do')
    expect(counts()).toEqual(['To do6', 'Handled today0'])
    expect(q('[data-today-view]')?.dataset.todayView).toBe('todo')
  })

  test('Undo and its keys walk back one card at a time; keys pressed in a field are the field’s', async () => {
    await open('Busy morning')
    for (const how of ['Done', 'Not a problem', 'Done']) await press(how)
    expect(q('[data-undo-count]')?.textContent).toMatch(/^· 3 to undo, or press (⌘Z|Ctrl\+Z)$/)
    await key({}, q('textarea')!)
    expect(counts()[0]).toBe('To do3')
    await key({}); await flush()
    expect(counts()[0]).toBe('To do4')
    await press('Undo')
    expect(front()).toBe(UNSHIPPED)
    await key({}); await flush()
    expect(front()).toBe(DISPUTE)
    expect(counts()).toEqual(['To do6', 'Handled today0'])
    // Nothing left: the keys do nothing.
    await key({})
    expect(counts()[0]).toBe('To do6')
  })

  test('a band dot of a handled card opens Handled today on that card', async () => {
    await open('Busy morning')
    await press('Done'); await press('Done')
    await press(`${DISPUTE}, done. Open Handled today`)
    expect(q('[data-today-view]')?.dataset.todayView).toBe('handled')
    expect(front()).toBe(DISPUTE)
  })
})

// A card's fix: what its button does, over the real store. Ways it could break: the button is missing or starts nothing; the
// card doesn't change; a teammate's shows a way into their task; a plain card (left out of `can`) is changed.
describe('fixing a card from Today', () => {
  const dockButtons = () => all('[role=toolbar] button').map(b => [...b.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join('')).filter(Boolean)
  const note = () => q('article[data-front] [data-fix-note]')
  /** Until the fix's own parts have loaded. */
  const ready = async () => { await act(async () => { await import('./FixCard') }); await flush() }

  test('the button starts it and opens its task; back on Today the card says the agent is on it, with no second start', async () => {
    await open('Normal'); await ready()
    expect(front()).toBe('Trail Shell Jacket (M, Olive) is oversold by 5')
    expect(dockButtons()).toEqual(['Tomorrow', 'Not a problem', 'Done', 'Ask Inhouse', 'Stop overselling'])
    expect(q('[data-ring-hint]')?.textContent).toContain('Nothing changes until you approve it.')
    await press('Stop overselling')
    await vi.waitFor(() => { if (useUi.getState().page !== 'chats') throw new Error('not opened') })
    const { chatId } = useUi.getState()
    act(() => useUi.setState({ page: 'today' })); await flush()
    expect(agent.read().todayFixes.open.oversell).toMatchObject({ state: 'working', taskId: chatId })
    expect(note()?.textContent).toContain('Your Inhouse agent is working on it.')
    expect(dockButtons()).toEqual(['Done', 'Open task'])
  })
  test("a teammate's fix names them and links nowhere; one that stopped can be started again; a card with neither keeps the plain dock", async () => {
    await open('Busy morning'); await ready()
    const turn = (title: string) => press(title, q('[aria-label="Cards by band"]')!)
    await turn('Returns open with no progress')
    expect(note()?.textContent).toContain('Dana Kim is on it.')
    expect(dockButtons()).toEqual(['Done', 'Ask Inhouse'])
    await turn('A product has negative stock')
    expect(dockButtons()).toEqual(['Tomorrow', 'Not a problem', 'Done', 'Ask Inhouse', 'Try again'])
    // This check started no fix and says nothing about one.
    close(); demo!.reset()
    await open('Partly checked'); await ready()
    await turn('Canvas Day Pack runs out Nov 20')
    expect(note()).toBeNull()
    expect(dockButtons()).toEqual(['Tomorrow', 'Not a problem', 'Done', 'Ask Inhouse'])
  })
  test('a card to reorder prepares the order, and its back shows the whole sum and when it was read', async () => {
    await open('Busy morning'); await ready()
    await press('Canvas Day Pack runs out Nov 20', q('[aria-label="Cards by band"]')!)
    expect(dockButtons().at(-1)).toBe('Prepare the order')
    expect(note()?.textContent).toBe("I'll prepare the order and the message to Fieldhouse Goods. You approve it first.")
    const facts = [...q('article[data-front]')!.querySelectorAll<HTMLElement>('[data-fact-value]')]
    expect(facts.map(f => [f.textContent, f.classList.contains('text-warning-text')])).toEqual([['Today, Nov 16', true], ['96 units', false], ['$2,160', false]])
    await act(async () => { await import('./ReorderSum') }); await flush()
    const sum = q('article[data-front] [data-reorder-sum]')!
    expect([...sum.querySelectorAll('dt')].map((dt, i) => `${dt.textContent}: ${sum.querySelectorAll('dd')[i]!.textContent}`)).toEqual([
      'Sells a day 42 in 14 days: 3', 'Days to cover 4 to deliver, 30 after: 34', 'Needed 3 × 34: 102', 'In stock: −12', 'On its way: 0', 'Short by: 90', 'Order packs of 12, minimum 60: 96 units', 'Cost 96 × $22.50: $2,160',
      'Trail Cap, Olive: 5 days of stock left',
    ])
    expect(sum.textContent).toMatch(/12 units last 4 days at that pace, to Nov 20\. Read from Shopify at 7:31\sAM\.$/)
  })
  test('a missing step is a button for an admin and only words for a member', async () => {
    const words = 'Let your Inhouse agent write to customers in Gorgias (turn on “Create ticket” in Tools).'
    await open('Busy morning'); await ready()
    await press('Done')
    expect([front(), note()?.textContent]).toEqual([UNSHIPPED, expect.stringContaining(words)])
    expect(dockButtons().at(-1)).toBe('Open Gorgias')
    close(); demo!.reset()
    await open('Busy morning', 'member'); await ready()
    await press('Done')
    expect(note()?.textContent).toMatch(/^.*Ask .* to let your Inhouse agent write to customers in Gorgias \(turn on “Create ticket” in Tools\)\.$/)
    expect(dockButtons().at(-1)).toBe('Ask Inhouse')
  })
})

describe('the money in the header', () => {
  test('sums the cards that have an amount and says how many; with none left, only the progress ring', async () => {
    await open('Busy morning')
    expect(q('[data-today-stake]')?.textContent).toBe('$2,036.94')
    expect(q('[data-today-side]')?.textContent).toContain('at stake in 3 of 6')
    expect(q('[data-finding="negative"] [data-card-lead]')?.textContent).toBe('4 units short')
    // The low stock and open returns cards have an amount too, but lead with their count: it is never in the sum.
    for (const id of ['dispute', 'unshipped', 'refunds']) await act(async () => { await agent.setAside(id, 'done') })
    await flush()
    expect(all('[data-finding]').map(e => e.dataset.finding)).toEqual(['negative', 'openreturns', 'runout'])
    expect(q('[data-today-stake]')).toBeNull()
    expect(q('[data-today-side]')?.textContent).toMatch(/^3\/6/)
    expect(q('[data-today-side]')?.textContent).not.toMatch(/stake|priced|amount/)
  })
})

describe('card backs', () => {
  test('legacy prose reads as one sentence, and a cross-tool card shows every found row', async () => {
    await open('Normal')
    await press('Ridge 30L Pack runs out in 9 days')
    await press(/^How I found this/, q('article[data-front]')!)
    const legacy = q('article[data-front] [data-ring-back]')!
    expect(legacy.querySelector('dl')).toBeNull()
    expect(legacy.textContent).toContain('At the current rate the Ridge 30L sells out on Wed, Nov 25. Kestrel Supply needs 14 days to deliver')
    // A legacy citation number stays hidden, and each source row names its record only when it has one.
    expect(legacy.textContent).not.toMatch(/Shopify · Stock · \d/)
    close()
    await open('Busy morning')
    await press(UNSHIPPED)
    await press(/^How I found this/, q('article[data-front]')!)
    const cross = q('article[data-front] [data-ring-back]')!
    const rows = [...cross.querySelectorAll('dl > div')].map(r => r.textContent)
    expect(rows).toHaveLength(4)
    expect(rows.at(-1)).toContain('5 more')
    expect(rows.at(-1)).toContain('$716.44')
    expect(cross.textContent).not.toMatch(/Shopify · Orders · 1/)
  })
})

describe('a long card back', () => {
  test('fades and takes the keys only while it has more than fits', async () => {
    // jsdom lays nothing out: the sizes are the test's, and the observer reports once, as a browser's does on observe.
    let height = 200
    vi.stubGlobal('ResizeObserver', class { tell: () => void; constructor(tell: () => void) { this.tell = tell } observe() { this.tell() } unobserve() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height)
    await open('Normal')
    const scroller = () => q('article[data-front] [data-back-scroll]')!
    expect(scroller().className).toContain('scroll-fade-b')
    expect(scroller().hasAttribute('tabindex')).toBe(false)
    close()
    height = 400
    await open('Normal')
    expect(scroller().tabIndex).toBe(0)
    expect(scroller().getAttribute('aria-label')).toBe('What I found')
  })
})

describe("the list of the day's handled cards", () => {
  test('undoing keeps the list with Redo and a banner, until it is shown', async () => {
    await open('Busy morning')
    for (let i = 0; i < 6; i++) await press('Done')
    expect(q('h2')?.textContent).toBe('You handled all 6 cards today')
    expect(q('[data-ring-hint]')).toBeNull()
    await press(`Undo: ${DISPUTE}`)
    expect(all('[data-handled]')).toHaveLength(6)
    expect(q('[data-back-banner]')?.textContent).toContain('1 card is back on Today.')
    await press(`Undo: ${UNSHIPPED}`)
    expect(q('[data-back-banner]')?.textContent).toContain('2 cards are back on Today.')
    await press(`Redo: ${DISPUTE}`)
    await press('Show it')
    expect(q('[data-today-view]')?.dataset.todayView).toBe('todo')
    expect(front()).toBe(UNSHIPPED)
    expect(counts()).toEqual(['To do1', 'Handled today5'])
  })

  test('the sample day opens on its list, and its rows undo the same way', async () => {
    await open('All handled')
    expect(q('[data-today-stake]')?.textContent).toBe('$0.00')
    await press(/^Undo: Refunds doubled/)
    expect(q('[data-back-banner]')?.textContent).toContain('1 card is back on Today.')
    await press('Show it')
    expect(front()).toBe('Refunds doubled on one product')
    expect(counts()).toEqual(['To do1', 'Handled today5'])
  })
})

describe('Ask Inhouse', () => {
  test('opening the composer handles nothing; sending the question marks the card asked, with its task', async () => {
    await open('Busy morning')
    await press('Ask Inhouse')
    expect(counts()).toEqual(['To do6', 'Handled today0'])
    await act(async () => q('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await flush()
    const { chatId } = useUi.getState()
    expect(chatId).toBeTruthy()
    close()
    await open()
    expect(counts()).toEqual(['To do5', 'Handled today1'])
    await press(/^Handled today/)
    expect(q('article[data-front] [data-band-chip]')?.textContent).toBe('ASKED INHOUSE')
    const saved = useTodayVisit.getState().asked
    act(() => useTodayVisit.setState({ asked: {} }))
    expect(q('article[data-front] [data-band-chip]')?.textContent).toBe('ASKED INHOUSE')
    expect(document.body.textContent).not.toContain('Open task')
    act(() => useTodayVisit.setState({ asked: saved }))
    await press('Open task')
    expect(useUi.getState()).toMatchObject({ page: 'chats', chatId })
  })

  test("a card restored without its words, when Today can't load, leaves its question as a plain draft that sends", async () => {
    await open("Couldn't load")
    const question = 'What should I do about this?'
    act(() => useUi.setState({ todayDraft: question, todayAbout: { id: 'p_restored', title: '', quote: '', task: null, question } }))
    await flush()
    expect(useUi.getState()).toMatchObject({ todayAbout: null, todayDraft: question })
    expect(q<HTMLButtonElement>('[data-composer-send]')?.disabled).toBe(false)
  })
})

describe('what each person gets', () => {
  test('a tool to reconnect: the button for an admin, who to ask for a member; Steps for an admin only', async () => {
    await open('Quiet day')
    expect(q('[data-tool-notice]')?.textContent).toMatch(/^Klaviyo needs reconnecting, so email checks were skipped at .*Reconnect Klaviyo$/)
    expect(q('h2')?.textContent).toBe('I ran 18 checks across 6 tools. None need you.')
    close()
    await open('Quiet day', 'member')
    expect(q('[data-tool-notice]')?.textContent).toMatch(/^Klaviyo wasn't read at .*\. Ask an admin to reconnect Klaviyo\.$/)
    close()
    await open('Busy morning', 'member')
    expect(q('[data-ring-back]')?.textContent).toContain('Open check report')
    expect(q('[data-ring-back]')?.textContent).not.toContain('Steps')
    expect(agent.me()?.role).toBe('member')
  })

  test('each scene opens with its own words', async () => {
    const said = async (s: Scenario) => { await open(s); const t = host.textContent ?? ''; close(); return t.replaceAll(' ', ' ') }
    const checking = await said('Checking now')
    for (const w of ['Reading your connected tools', '2 of 5 tools', 'Sign-in expired, skipped', '1 found so far', 'The cards from yesterday stay until this ends.']) expect(checking).toContain(w)
    const stopped = await said('Check failed')
    for (const w of ['The 7:30 AM check stopped early.', '7:33 AM, 3 minutes in', 'ShipBob, while reading shipments', 'Shopify, Stripe and Gorgias', 'STILL OPEN FROM']) expect(stopped).toContain(w)
    expect(await said('Store disconnected')).toContain('Disconnected yesterday at 4:12 PM.')
  })
})
