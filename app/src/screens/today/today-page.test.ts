// @vitest-environment jsdom
// Today on a computer, over the app's real store and the demo's real agent: what the switch, Undo and the list do to each
// other, which the pure tests of each part can't see. Ways it could break, written first:
//  - a handled card isn't in Handled today, or bringing it back doesn't put it in To do;
//  - Undo stops after one card, or the keys also undo while someone types;
//  - undoing a row of the day's list loses the list, or "Show it" shows nothing;
//  - opening the composer marks a card asked, or sending its question doesn't;
//  - the header names a sum no card has, or puts words in its place;
//  - a card restored without its words stays attached when Today can't load, leaving its question unsendable;
//  - a member gets an admin's button;
//  - Not a problem makes a rule nobody confirmed, loses the card when its rule can't be saved, or its Undo leaves the rule;
//  - what a rule left out isn't on the page, whatever Today shows;
//  - a tool's row takes the place of the amber line that says a later check failed, didn't run or missed something else.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SEVERITIES } from '../../../shared/contract/today-kinds'
import { RULES_FULL } from '../../../shared/contract/error-codes'
import { AgentError, type Scenario } from '../../agent/types'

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
const { useTodayVisit, undoAside } = await import('../../state/today-visit')
const { Today } = await import('../Today')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await Promise.all([
  import('../../agent/mock-actions'),
  import('../../agent/mock-check-rules'),
  import('../../agent/mock-fixes'),
  import('../../agent/sample-results'),
  import('../../report-send'),
  import('../chat/markdown/renderer'),
  import('../chat/run'),
  import('../results/words'),
  import('./FixCard'),
  import('./LeftOut'),
  import('./ReorderSum'),
])

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const close = () => { act(() => root?.unmount()); root = null; host?.remove() }
afterEach(() => { close(); vi.restoreAllMocks() })
beforeEach(() => {
  store.clear()
  demo!.reset()
  useTodayVisit.setState({ acts: [], back: {}, stay: false, asked: {}, rules: {} })
})

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve)) })
async function open(scenario?: Scenario, viewAs: 'admin' | 'member' = 'admin') {
  if (scenario) { await scenesReady; act(() => demo!.setDemo({ scenario, viewAs })) }
  act(() => useUi.setState({ page: 'today', phone: false, todayDraft: '', todayAbout: null, chatId: null }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Today))))
  // The scenes load on demand.
  await act(async () => { await import('./scenes/Body') })
  await act(async () => { await import('./NotAProblem') })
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

const dockButtons = () => all('[role=toolbar] button').map(b => [...b.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join('')).filter(Boolean)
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
    expect(q('article[data-front] [data-band-chip]')?.textContent).toBe('Back Tomorrow')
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
    for (const how of ['Done', 'Not a problem', 'Just this once', 'Done']) await press(how)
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

describe('Not a problem', () => {
  /** What the front card asks, once its side has loaded. */
  const why = async () => { await press('Not a problem'); await act(async () => { await import('./NotAProblem') }); await flush(); return q('[data-ring-why]')! }
  const rules = async () => (await agent.checkRules.list()).map(r => `${r.kind}: ${r.words}`)
  const hint = () => q('[data-ring-hint]')?.textContent
  /** Handles five cards Done, then saves a rule with the last one's first reason. */
  const saveRuleOnLast = async () => {
    for (let i = 0; i < 5; i++) await press('Done')
    const title = front()!
    const side = await why()
    await act(async () => { side.querySelector<HTMLElement>('[data-reason]')!.click() }); await flush()
    await press('Save the rule', side)
    return title
  }

  test('the phone menu asks why before dismissal and Undo by id removes only the new rule', async () => {
    await open('Busy morning')
    await act(async () => useUi.setState({ phone: true }))
    const before = await rules()
    const more = q('article[data-finding] button[aria-label^="More actions"]')!
    const id = more.closest('article')!.getAttribute('data-finding')!
    await act(async () => { more.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })) })
    const dismiss = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(el => el.textContent?.includes('Not a problem'))!
    await act(async () => { dismiss.click() })
    expect(document.body.textContent).toContain("Why isn't this a problem?")
    expect(agent.getSnapshot().setAside[id]).toBeUndefined()
    await act(async () => { document.querySelector<HTMLElement>('[data-reason]')!.click() })
    await act(async () => { document.querySelector<HTMLElement>('[data-save-rule]')!.click() })
    expect(await rules()).toHaveLength(before.length + 1)
    expect(agent.read().activity.today[0]?.text).toContain('added a rule')
    await act(async () => { undoAside(id) })
    expect(await rules()).toEqual(before)
    expect(agent.read().activity.today[0]?.text).toContain('removed a rule')
  })

  test('a reason offers its rule in plain words, and only Save the rule makes it; Undo takes both back', async () => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    expect(document.activeElement?.textContent).toBe("Why isn't this a problem?")
    expect([...side.querySelectorAll('[data-reason]')].map(b => b.textContent)).toEqual(["They're preorders", 'The customer asked us to wait', 'They ship straight from the supplier'])
    expect(dockButtons()).toEqual(['Tomorrow', 'Not a problem', 'Done', 'Ask Inhouse'])
    await press('The customer asked us to wait', side)
    expect(side.querySelector('[data-rule-sentence]')?.textContent).toBe('Ignore orders a customer asked us to hold in late orders.')
    expect(await rules()).toEqual(before)
    await press('Save the rule', side)
    expect(await rules()).toEqual(['late-orders: orders a customer asked us to hold', ...before])
    expect(front()).not.toBe(UNSHIPPED)
    expect(hint()).toMatch(/^Rule saved\. The .+ follows it\./)
    await press('Undo')
    expect(front()).toBe(UNSHIPPED)
    expect(await rules()).toEqual(before)
  })

  test('a rule saved with the last card is said under the day’s list too, and its Undo there takes both back', async () => {
    await open('Busy morning')
    for (let i = 0; i < 5; i++) await press('Done')
    const before = await rules()
    const side = await why()
    await act(async () => { side.querySelector<HTMLElement>('[data-reason]')!.click() }); await flush()
    await press('Save the rule', side)
    expect(q('[data-today-view]')?.dataset.todayView).toBe('list')
    expect(await rules()).toHaveLength(before.length + 1)
    const said = q('[data-list-hint]')!
    expect(said.textContent).toMatch(/^Rule saved\. The .+ follows it\.See the rulesUndo/)
    await press('Undo', said)
    expect(await rules()).toEqual(before)
    expect(q('[data-list-hint]')).toBeNull()
  })

  test('a rule saved with the last card is said while a check runs too, and its Undo there takes both back', async () => {
    await scenesReady
    const real = agent.read.bind(agent)
    const progress = { startedAt: real().routines[0]!.next!, found: null, sources: [] }
    let last: { from: unknown; to: ReturnType<typeof real> } | null = null
    vi.spyOn(agent, 'read').mockImplementation(() => {
      const from = real()
      if (last?.from !== from) last = { from, to: { ...from, todayScene: { ...from.todayScene, progress } } }
      return last.to
    })
    await open('Busy morning')
    for (let i = 0; i < 5; i++) await press('Done')
    const before = await rules()
    const side = await why()
    await act(async () => { side.querySelector<HTMLElement>('[data-reason]')!.click() }); await flush()
    await press('Save the rule', side)
    expect(q('[data-today-view]')?.dataset.todayView).toBe('scene')
    const said = q('[data-list-hint]')!
    expect(said.textContent).toContain('Rule saved.')
    await press('Undo', said)
    expect(await rules()).toEqual(before)
    expect(front()).toBeTruthy()
  })

  test('the row’s Undo and Bring back take the rule back too, so the next check can show the card again', async () => {
    await open('Busy morning')
    for (let i = 0; i < 5; i++) await press('Done')
    const before = await rules()
    const save = async () => {
      const side = await why()
      await act(async () => { side.querySelector<HTMLElement>('[data-reason]')!.click() }); await flush()
      await press('Save the rule', side)
      expect(await rules()).toHaveLength(before.length + 1)
    }
    await save()
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    expect(await rules()).toEqual(before)
    expect(q('[data-list-hint]')).toBeNull()
    // Undo pressed twice fast is an Undo and a Redo: the rule is saved again, and its next Undo still takes it back.
    await press(/^Redo: /)
    expect(await rules()).toHaveLength(before.length + 1)
    expect(q('[data-list-hint]')?.textContent).toContain('Rule saved.')
    // Even when its removal reaches the server late.
    let letGo = () => {}
    const held = new Promise<void>(resolve => { letGo = resolve })
    const remove = agent.checkRules.remove.bind(agent.checkRules)
    vi.spyOn(agent.checkRules, 'remove').mockImplementationOnce(async id => { await held; await remove(id) })
    const row = q('[data-handled][data-reason=dismissed]')!
    await act(async () => { button(/^Undo: /, row).click() })
    await act(async () => { button(/^Redo: /).click(); button(/^Redo: /).click() }); await flush()
    letGo(); await flush()
    expect(await rules()).toHaveLength(before.length + 1)
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    expect(await rules()).toEqual(before)
    await press('Show it')
    await save()
    await press(/^Handled today/)
    for (let i = 0; i < 6 && q('article[data-front] [data-band-chip]')?.textContent !== 'Not a problem'; i++) await key({ key: 'ArrowRight', ctrlKey: false }, q('article[data-front]')!)
    await press('Bring back to To do')
    expect(await rules()).toEqual(before)
  })

  test('a refused set-aside takes back the rule its Save just made, so the next Save’s Undo takes it back too', async () => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    await press('The customer asked us to wait', side)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(agent, 'setAside').mockRejectedValueOnce(new Error('down'))
    await press('Save the rule', side)
    expect(await rules()).toEqual(before)
    expect(counts()[0]).toBe('To do5')
    await press(UNSHIPPED)
    const again = await why()
    await press('The customer asked us to wait', again)
    await press('Save the rule', again)
    expect(await rules()).toHaveLength(before.length + 1)
    await press('Undo')
    expect(await rules()).toEqual(before)
  })

  test('a refused Redo takes back the rule it saved again, so the next Redo’s Undo takes it back too', async () => {
    await open('Busy morning')
    const before = await rules()
    await saveRuleOnLast()
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    expect(await rules()).toEqual(before)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(agent, 'setAside').mockRejectedValueOnce(new Error('down'))
    await press(/^Redo: /)
    expect(await rules()).toEqual(before)
    expect(q('[data-handled][data-reason=back]')).not.toBeNull()
    await press(/^Redo: /)
    expect(await rules()).toHaveLength(before.length + 1)
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    expect(await rules()).toEqual(before)
  })

  /** The next rule removal reaches the server only when `letGo` is called. */
  const holdRemoval = () => {
    let letGo = () => {}
    const held = new Promise<void>(resolve => { letGo = resolve })
    const remove = agent.checkRules.remove.bind(agent.checkRules)
    vi.spyOn(agent.checkRules, 'remove').mockImplementationOnce(async id => { await held; await remove(id) })
    return () => { letGo() }
  }

  test('a Save pressed again before a refused one took its rule back keeps the new rule', async () => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    await press('The customer asked us to wait', side)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(agent, 'setAside').mockRejectedValueOnce(new Error('down'))
    const letGo = holdRemoval()
    await press('Save the rule', side)
    await press(UNSHIPPED)
    const again = await why()
    await press('The customer asked us to wait', again)
    await press('Save the rule', again)
    letGo(); await flush()
    expect(await rules()).toHaveLength(before.length + 1)
    await press('Undo')
    expect(await rules()).toEqual(before)
  })

  test('a Redo pressed again before a refused one took its rule back keeps the new rule', async () => {
    await open('Busy morning')
    const before = await rules()
    await saveRuleOnLast()
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(agent, 'setAside').mockRejectedValueOnce(new Error('down'))
    const letGo = holdRemoval()
    await press(/^Redo: /)
    await press(/^Redo: /)
    letGo(); await flush()
    expect(await rules()).toHaveLength(before.length + 1)
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    expect(await rules()).toEqual(before)
  })

  test('a refused set-aside leaves a rule that was already there', async () => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    await press("They're preorders", side)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(agent, 'setAside').mockRejectedValueOnce(new Error('down'))
    await press('Save the rule', side)
    expect(await rules()).toEqual(before)
  })

  test('a slow Redo does not overtake a card handled since, and takes back the rule it saved', async () => {
    await open('Busy morning')
    const before = await rules()
    const title = await saveRuleOnLast()
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    expect(await rules()).toEqual(before)
    let letAdd = () => {}
    const held = new Promise<void>(resolve => { letAdd = resolve })
    const add = agent.checkRules.add.bind(agent.checkRules)
    vi.spyOn(agent.checkRules, 'add').mockImplementationOnce(async rule => { await held; return add(rule) })
    await act(async () => { button(/^Redo: /).click() }); await flush()
    await press('Show it')
    expect(front()).toBe(title)
    await press('Done')
    letAdd(); await flush()
    expect(await rules()).toEqual(before)
    expect(all('[data-handled]').find(r => r.textContent.includes(title))?.dataset.reason).toBe('done')
    expect(q('[data-list-hint]')?.textContent ?? '').not.toContain('Rule saved.')
  })

  test('a slow Redo overtaken by Done leaves a rule that was already there', async () => {
    await open('Busy morning')
    const before = await rules()
    const title = await saveRuleOnLast()
    const made = (await agent.checkRules.list())[0]!
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    await agent.checkRules.add({ kind: made.kind, words: made.words, skus: made.skus })
    let letAdd = () => {}
    const held = new Promise<void>(resolve => { letAdd = resolve })
    const add = agent.checkRules.add.bind(agent.checkRules)
    vi.spyOn(agent.checkRules, 'add').mockImplementationOnce(async rule => { await held; return add(rule) })
    await act(async () => { button(/^Redo: /).click() }); await flush()
    await press('Show it')
    await press('Done')
    letAdd(); await flush()
    expect(await rules()).toEqual([`${made.kind}: ${made.words}`, ...before])
    expect(all('[data-handled]').find(r => r.textContent.includes(title))?.dataset.reason).toBe('done')
  })

  test('a Redo at the rule limit says to remove a rule first', async () => {
    await open('Busy morning')
    const before = await rules()
    await saveRuleOnLast()
    await press(/^Undo: /, q('[data-handled][data-reason=dismissed]')!)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(agent.checkRules, 'add').mockRejectedValueOnce(new AgentError('invalid', 'full', { reason: RULES_FULL }))
    await press(/^Redo: /)
    expect(useUi.getState().toasts.at(-1)?.text).toBe("The rule couldn't be saved again, so the card is still on Today. The check already follows as many rules as it can. Remove one first.")
    expect(await rules()).toEqual(before)
    expect(q('[data-handled][data-reason=back]')).not.toBeNull()
  })

  test.each([
    ['pressed Done on it', () => press('Done'), ['To do4', 'Handled today2']],
    ['turned to another card', () => press('Turn on'), ['To do5', 'Handled today1']],
  ] as const)('a slow Save the rule leaves the cards alone, and takes its rule back, when the person has %s', async (_, moveOn, after) => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    await press('The customer asked us to wait', side)
    let letAdd = () => {}
    const held = new Promise<void>(resolve => { letAdd = resolve })
    const add = agent.checkRules.add.bind(agent.checkRules)
    vi.spyOn(agent.checkRules, 'add').mockImplementationOnce(async rule => { await held; return add(rule) })
    const pressedOn = front()
    await press('Save the rule', side)
    await moveOn()
    expect(front()).not.toBe(pressedOn)
    const next = front()
    letAdd(); await flush()
    expect(counts()).toEqual(after)
    expect(front()).toBe(next)
    expect(await rules()).toEqual(before)
  })

  test('a few words are quoted in the rule, as one plain line; Just this once makes none', async () => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    const field = side.querySelector<HTMLInputElement>('[data-own-reason]')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '  a friend\tof ours ') ; field.dispatchEvent(new Event('input', { bubbles: true })) })
    await press('Next', side)
    expect(side.querySelector('[data-rule-sentence]')?.textContent).toBe('Ignore late orders like this: “a friend of ours”.')
    await press('Just this once', side)
    expect(await rules()).toEqual(before)
    expect(hint()).toContain(`Not a problem: ${UNSHIPPED}.`)
  })

  test('a rule already there is not made twice, and Undo leaves it', async () => {
    await open('Busy morning')
    await press('Done')
    const before = await rules()
    const side = await why()
    await press("They're preorders", side)
    await press('Save the rule', side)
    await press('Undo')
    expect(await rules()).toEqual(before)
  })

  test("a rule that couldn't be saved keeps the card and says so", async () => {
    await open('Busy morning')
    const side = await why()
    await press(/./, side.querySelector('[data-reason]')!.parentElement!)
    vi.spyOn(agent.checkRules, 'add').mockRejectedValueOnce(new Error('down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await press('Save the rule', side)
    expect(side.querySelector('[role=alert]')?.textContent).toBe("The rule couldn't be saved. Try again.")
    expect(front()).toBe(DISPUTE)
  })

  test('a card of a kind only a newer server names can still be set aside, with no rule to offer', async () => {
    await scenesReady
    const real = agent.read.bind(agent)
    let last: { from: unknown; to: ReturnType<typeof real> } | null = null
    vi.spyOn(agent, 'read').mockImplementation(() => {
      const from = real()
      if (last?.from !== from) last = { from, to: { ...from, problems: from.problems.map(p => (p.title === DISPUTE ? { ...p, leaveOut: { kind: 'later-kind', skus: [] } } : p)) } }
      return last.to
    })
    await open('Busy morning')
    const side = await why()
    expect(side.querySelectorAll('[data-reason], [data-own-reason]')).toHaveLength(0)
    await press('Just this once', side)
    expect(counts()).toEqual(['To do5', 'Handled today1'])
  })

  test('pressing it again, or the way back, turns the card back with nothing set aside', async () => {
    await open('Busy morning')
    const side = await why()
    expect(button('Not a problem').getAttribute('aria-pressed')).toBe('true')
    await press('Back to the card', side)
    expect(button('Not a problem').getAttribute('aria-pressed')).toBe('false')
    await press('Not a problem')
    await press('Not a problem')
    expect(button('Not a problem').getAttribute('aria-pressed')).toBe('false')
    expect(counts()).toEqual(['To do6', 'Handled today0'])
  })
})

describe('what a rule left out', () => {
  const line = async () => { await act(async () => { await import('./LeftOut') }); await flush(); return q('[data-left-out]') }
  test('is under the cards, and one press opens the rules', async () => {
    await open('Normal')
    expect((await line())?.textContent).toBe('Left out by your rule: 2 late orders')
    await act(async () => (await line())!.click())
    expect(useUi.getState().pop).toBe('rules')
  })
  test('an urgent one says so on a clear day too, whose receipt never calls it none', async () => {
    await scenesReady
    const real = agent.read.bind(agent)
    const quiet = { rule: 'cr_demoPreorders000000000', kind: 'late-orders', count: 1, sev: SEVERITIES[1] } as const
    let last: { from: unknown; to: ReturnType<typeof real> } | null = null
    vi.spyOn(agent, 'read').mockImplementation(() => {
      const from = real()
      if (last?.from !== from) last = { from, to: { ...from, todayScene: { ...from.todayScene, leftOut: [quiet], receipt: from.todayScene.receipt?.map(r => (r.key === 'late-orders' ? { ...r, state: 'notRead' as const, note: null } : r)) ?? null } } }
      return last.to
    })
    await open('Quiet day')
    const l = await line()
    expect([l?.textContent, l?.dataset.leftOut]).toEqual(['Left out by your rule: 1 urgent late order', 'urgent'])
    expect(q('[data-receipt="late-orders"]')?.textContent).toMatch(/Left out by your rule$/)
    expect(host.textContent).toContain('Nothing outside your rules needs you today.')
    expect(host.textContent).toContain('Checked')
    expect(host.textContent).not.toMatch(/all clear|all caught up|nothing found|none need you|nothing needs you/i)
  })
})

// A card's fix: what its button does, over the real store. Ways it could break: the button is missing or starts nothing; the
// card doesn't change; a teammate's shows a way into their task; a plain card (left out of `can`) is changed.
describe('fixing a card from Today', () => {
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
    const words = 'Let your Inhouse agent write to customers in Gorgias (turn on “Create ticket” in Plugins > Connectors).'
    await open('Busy morning'); await ready()
    await press('Done')
    expect([front(), note()?.textContent]).toEqual([UNSHIPPED, expect.stringContaining(words)])
    expect(dockButtons().at(-1)).toBe('Open Gorgias')
    close(); demo!.reset()
    await open('Busy morning', 'member'); await ready()
    await press('Done')
    expect(note()?.textContent).toMatch(/^.*Ask .* to let your Inhouse agent write to customers in Gorgias \(turn on “Create ticket” in Plugins > Connectors\)\.$/)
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
    expect(q('article[data-front] [data-band-chip]')?.textContent).toBe('Asked Inhouse')
    const saved = useTodayVisit.getState().asked
    act(() => useTodayVisit.setState({ asked: {} }))
    expect(q('article[data-front] [data-band-chip]')?.textContent).toBe('Asked Inhouse')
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

  test("a card restored without its words is attached again once Today loads after a failed read", async () => {
    await open('Busy morning')
    const card = agent.read().problems.find(p => p.title === UNSHIPPED)!
    await act(async () => demo!.setDemo({ scenario: "Couldn't load", viewAs: 'admin' })); await flush()
    const question = 'What should I do about this?'
    act(() => useUi.setState({ todayDraft: question, todayAbout: { id: card.id, title: '', quote: '', task: null, question } }))
    await flush()
    expect(useUi.getState().todayAbout).toBeNull()
    await act(async () => demo!.setDemo({ scenario: 'Busy morning', viewAs: 'admin' })); await flush()
    expect(useUi.getState()).toMatchObject({ todayAbout: { id: card.id, title: UNSHIPPED, question }, todayDraft: question })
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
  })

  describe('a tool the check skipped, beside a status card', () => {
    /** Busy morning with Klaviyo signed out for the last good check, and today's status card. */
    const openWith = async (cause: 'failed' | 'not_run' | 'incomplete', title: string) => {
      await scenesReady
      act(() => demo!.setDemo({ scenario: 'Busy morning', viewAs: 'admin' }))
      const from = agent.read()
      const at = from.routines[0]!.last!.at
      const card = { ...from.problems.find(p => p.title === DISPUTE)!, id: `p_check_2026-12-15_${cause}_AAAAAAAAAAAAAAAAAAAAAA`, title, sub: '', logos: ['shopify'], draftedAt: at }
      const to = { ...from, problems: [...from.problems, card], todayScene: { ...from.todayScene, skippedTool: 'klaviyo', skippedTools: [{ tool: 'klaviyo', name: 'Klaviyo', reason: 'login_expired' as const, areaNote: 'Its sign-in expired', at }] } }
      vi.spyOn(agent, 'read').mockReturnValue(to)
      await open()
      expect(q('[data-tool-notice=klaviyo]')).not.toBeNull()
      expect(q('article[data-front]')).not.toBeNull()
      return q('[data-check-line=amber]')?.textContent ?? null
    }
    const why = (areas: string) => `The 7:30 AM check couldn't read everything: ${areas}`

    test('a later check that failed or never ran keeps its line and its button', async () => {
      expect(await openWith('failed', "The 11:30 AM check didn't finish")).toMatch(/The 11:30 AM check didn't finish\..*Run the check again$/)
      close(); vi.restoreAllMocks()
      expect(await openWith('not_run', "The 11:30 AM check hasn't run")).toMatch(/The 11:30 AM check hasn't run\..*Run the check again$/)
    })

    test('a check that also missed part of another tool says so; one that missed only that tool leaves it to the row', async () => {
      expect(await openWith('incomplete', why('refunds, Klaviyo campaigns, Klaviyo flows'))).toContain('refunds')
      close(); vi.restoreAllMocks()
      expect(await openWith('incomplete', why('Klaviyo campaigns, Klaviyo flows'))).toBeNull()
      expect(q('[data-check-line]')?.textContent).toMatch(/^Checked /)
    })
  })

  test('a running Run now replaces the checked line and an earlier amber line while cards stay open', async () => {
    await scenesReady
    act(() => demo!.setDemo({ scenario: 'Busy morning', viewAs: 'admin' }))
    const from = agent.read()
    const startedAt = { iso: new Date(from.todayCheck.lastAt!.ms + 69 * 60_000).toISOString(), ms: from.todayCheck.lastAt!.ms + 69 * 60_000 }
    const failed = { ...from.problems.find(p => p.title === DISPUTE)!, id: 'p_check_2026-12-15_failed_BBBBBBBBBBBBBBBBBBBBBB', title: "The 11:30 AM check didn't finish", sub: '', logos: ['shopify'], draftedAt: startedAt }
    vi.spyOn(agent, 'read').mockReturnValue({ ...from, problems: [...from.problems, failed], todayScene: { ...from.todayScene, progress: { startedAt, found: null, sources: [] } } })
    await open()
    expect(q('article[data-front]')).not.toBeNull()
    expect(q('[data-check-line=amber]')).toBeNull()
    expect(q('[data-check-line]')?.textContent).toMatch(/^The \d{1,2}:\d\d\s[AP]M check started\. Usually done in about 3 minutes\.$/)
  })

  test('each scene opens with its own words', async () => {
    const said = async (s: Scenario) => { await open(s); const t = host.textContent ?? ''; close(); return t.replaceAll(' ', ' ') }
    const checking = await said('Checking now')
    for (const w of ['Reading your connected tools', '2 of 5 tools', 'Sign-in expired, skipped', '1 found so far', 'The cards from yesterday stay until this ends.']) expect(checking).toContain(w)
    const stopped = await said('Check failed')
    for (const w of ['The 7:30 AM check stopped early.', '7:33 AM, 3 minutes in', 'ShipBob, while reading shipments', 'Shopify, Stripe and Gorgias', 'Still open from']) expect(stopped).toContain(w)
    expect(await said('Store disconnected')).toContain('Disconnected yesterday at 4:12 PM.')
  })
})
