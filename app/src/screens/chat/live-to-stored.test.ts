// @vitest-environment jsdom
// A streamed block is one element from its first live word to its stored part (Chats.tsx `liveNotes`, Parts.tsx
// `TextPart`): the demo writes an answer live, then stores it, and the note, its first text node and its code block are the
// same DOM nodes before and after. Ways it could fail, written first:
//  - the stored part mounts a second copy in another slot (the live words and the stored text are different elements);
//  - the stored part keeps the slot but not the key, or the markdown swaps its component set (every node remounts, a code
//    block loses its colours);
//  - a mermaid fence shows as its source in a code block while live, or as nothing (its box appears only at the swap);
//  - the stored note stays inert, or keeps the live words' marker;
//  - live words load a picture or link anywhere, even to a host the brand lists, before the server checked them.
// The pictures of an answer are the same live and read back: another arrangement, a draft as a result, or motion on a reload.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MockAgent } from '../../agent/mock'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Element.prototype.scrollTo = () => undefined
Element.prototype.scrollBy = () => undefined
Element.prototype.scrollIntoView = () => undefined

const { agent, demo } = await import('../../agent')
const { useUi, openChatKey } = await import('../../state/store')
const { liveWords } = await import('../../state/live-words')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { Chats } = await import('../Chats')
const { AgentPart } = await import('./Parts')
// The renderer's chunk is in, as the idle prefetch has it on the page: the raw text before it loads is another item's frame.
await (await import('./markdown')).preloadMarkdown()
// The demo loads its chat engine and stores with the first read: warm, so the fake clock never runs its steps out while
// the answer waits on a real module load (on a loaded runner the load took longer than every step).
await (agent as unknown as MockAgent).preload()
// The store loads the chat's run code with the first send: warm too, so the answer doesn't wait on that real load while
// the fake clock's 30 s pass.
await import('./run')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let host: HTMLElement
beforeEach(() => {
  store.clear()
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  demo!.reset()
  // The page's main region, as the shell has it: the chat-open speed mark's watcher (settle-watch.ts) watches it.
  host = document.createElement('main')
  host.id = 'main'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); liveWords.clear() })

/** Runs the page's clock in 50 ms steps until `done`, at most 30 s of it. */
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 600 && !done(); i++) await act(async () => { await vi.advanceTimersByTimeAsync(50) })
  expect(done(), what).toBe(true)
}

/** The element's first text node with words in it. */
function firstText(el: Element): Text | null {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) })
  return walk.nextNode() as Text | null
}

/** Calls `see` with the live words' element at each change of the page: they can come and go between two steps of the clock. */
function watchLive(see: (el: HTMLElement) => void) {
  new MutationObserver(() => {
    const el = host.querySelector<HTMLElement>('[data-live-words]')
    if (el !== null) see(el)
  }).observe(host, { subtree: true, childList: true, characterData: true, attributes: true })
}

/** Asks, and waits for the first live words: their element, and whether it was inert while they showed. */
async function ask(question: string) {
  useUi.setState({ page: 'chats' })
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Chats))))
  const live: { note: HTMLElement; inert: boolean }[] = []
  watchLive(el => { if (live.length === 0 && firstText(el) !== null) live.push({ note: el, inert: el.hasAttribute('inert') }) })
  void useUi.getState().ask(question)
  await until(() => live.length > 0, 'the answer is written live')
  return live[0]!
}

test('a streamed block keeps its element, its first text node and its code block when its stored part takes over', async () => {
  // The page as it was the moment the stored part came, before it was drawn (the store tells the live words first).
  let before: { text: Text | null; code: Element | null } | null = null
  const stored = liveWords.stored
  vi.spyOn(liveWords, 'stored').mockImplementation((chat, ev) => {
    const live = host.querySelector('[data-live-words]')
    if (before === null && live !== null && ev.type === 'part' && ev.part.type === 'text') before = { text: firstText(live), code: live.querySelector('[data-md-code]') }
    stored(chat, ev)
  })
  const { note, inert } = await ask("Give me the query for last week's orders by SKU")
  expect(inert, 'live words are inert').toBe(true)
  await until(() => host.querySelector('[data-live-words]') === null && before !== null, 'the stored part takes over')
  const swap = before as unknown as { text: Text | null; code: Element | null }
  expect(note.isConnected, 'the note is the stored part\'s element').toBe(true)
  expect(note.hasAttribute('data-part-id'), 'it is the stored part now').toBe(true)
  expect(note.hasAttribute('inert'), 'the stored part is not inert').toBe(false)
  expect(swap.text, 'the live words had a text node').not.toBeNull()
  expect(firstText(note), 'the first text node is the same node').toBe(swap.text)
  expect(swap.code, 'the answer\'s code block showed live').not.toBeNull()
  expect(swap.code!.isConnected, 'the code block is the same node').toBe(true)
})

test("a turn's last note steps up into the answer card as the same element, its text node kept", async () => {
  // The page as it was when the turn ended, before it was drawn: its notes, the last one about to be the card.
  let before: { note: Element; text: Text | null } | null = null
  const stored = liveWords.stored
  vi.spyOn(liveWords, 'stored').mockImplementation((chat, ev) => {
    const notes = host.querySelectorAll('[data-note]')
    if (before === null && ev.type === 'turn.finished' && notes.length > 1) before = { note: notes[notes.length - 1]!, text: firstText(notes[notes.length - 1]!) }
    stored(chat, ev)
  })
  await ask('Which products will run out before Black Friday?')
  await until(() => before !== null && host.querySelector('[data-answer-card]') !== null, 'the turn ends with its notes and its card')
  const end = before as unknown as { note: Element; text: Text | null }
  expect(end.note.isConnected, 'the last note is the card').toBe(true)
  expect(end.note.hasAttribute('data-answer-card')).toBe(true)
  expect(end.text, 'the last note had words').not.toBeNull()
  expect(firstText(end.note), 'its first text node is the same node').toBe(end.text)
})

test('a mermaid fence written live is the diagram box waiting to be drawn, never its source as code', async () => {
  const seen: { code: boolean; box: boolean }[] = []
  watchLive(el => seen.push({ code: /flowchart LR/.test(el.textContent ?? ''), box: el.querySelector('[data-md-diagram][data-state="drawing"]') !== null }))
  const { note } = await ask('Draw a flowchart of our refund steps')
  await until(() => host.querySelector('[data-live-words]') === null && host.querySelector('[data-answer-card]') !== null, 'the stored answer takes over')
  expect(seen.some(s => s.box), 'the diagram box showed while the words were live').toBe(true)
  expect(seen.filter(s => s.code), 'the diagram\'s source showed as text while live').toEqual([])
  expect(note.isConnected, 'the note is the stored part\'s element').toBe(true)
})

test('live words link nowhere, even to a listed host; the same words stored do, and no picture ever loads', async () => {
  // ups.com is on the demo brand's list of websites, so the checked, stored text may link to it and its picture.
  const text = 'A chart ![chart](https://ups.com/chart.png), a [tracking page](https://ups.com/track) and [Tools](#/tools) here.'
  const turnId = 't_Aaaaaaaaaaaaaaaaaaaaaa'
  const part = (t: string, live?: { turnId: string; block: number }) => createElement(TooltipProvider, null, createElement(AgentPart, { part: { type: 'text', text: t }, trace: '', id: 'p1', chat: 'c1', live }))
  await act(async () => root.render(part('', { turnId, block: 0 })))
  await act(async () => liveWords.take('c1', [{ kind: 'state', turnId, state: 'writing' }, { kind: 'text', turnId, block: 0, offset: 0, text }]))
  await until(() => (host.textContent ?? '').includes('here.'), 'the live words show')
  expect(host.querySelector('img'), 'a live picture').toBeNull()
  expect(host.querySelector('a'), 'a live link').toBeNull()
  // Stored and revealed whole (not animated): the listed host's picture (its words as a link, never loaded) and link are
  // drawn, in-app route too.
  await act(async () => root.render(part(text)))
  expect(host.querySelector('img'), 'a picture loaded').toBeNull()
  expect([...host.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual(['https://ups.com/chart.png', 'https://ups.com/track', '#/tools'])
  expect(host.querySelector('[data-md-picture]')?.textContent).toBe('chart')
})

test('the pictures an answer chose, its drafts and the one that failed are the same after a reload as they were live, and nothing moves', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  HTMLImageElement.prototype.decode = () => Promise.resolve()
  await (await import('./media-chunk')).mediaChunk.load()
  const grid = () => [...host.querySelectorAll('ol[aria-label="Images"] > li')].map(t => t.querySelector('img')?.alt ?? t.getAttribute('data-picture'))
  const row = () => host.querySelector<HTMLButtonElement>('[data-drafts] > button')
  const look = async () => {
    const closed = [grid(), row()?.textContent]
    await act(async () => row()!.click())
    return [...closed, [...host.querySelectorAll('ol[aria-label="Drafts"] > li')].map(t => t.querySelector('img')?.alt ?? t.textContent)]
  }
  await ask('Make Riviera prints and pick the best eight')
  await until(() => row() !== null && useUi.getState().runs[openChatKey(useUi.getState(), agent.read())!] === undefined, 'the answer ends')
  const live = await look()
  expect(live[0]).toEqual(['4-1', '5-2', '6-2', '5-5', '4-4', '6-3', '5-1', '5-4'].map((n, i) => `Image ${i + 1}: riviera-prints-7c1e4${n}.webp`))
  expect(live[1]).toContain('Show 5 drafts')
  expect(live[2]).toHaveLength(6)
  const id = openChatKey(useUi.getState(), agent.read())!
  act(() => root.unmount())
  root = createRoot(host)
  useUi.setState({ views: {}, history: {} })
  useUi.getState().loadHistory(id)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Chats))))
  await until(() => row() !== null, 'the stored answer shows')
  expect(host.querySelector('ol[aria-label="Images"] .animate-step-in, [data-drafts].animate-step-in')).toBeNull()
  expect(await look()).toEqual(live)
})
