// The side panel's opening rule, on the store and the demo's agent. Ways it can fail, written first:
//  1. it doesn't open for a page the agent saves while this tab watches the answer;
//  2. it opens twice for one file, or opens again after the person closed it;
//  3. it opens for an answer replayed when the tab follows a run it didn't start (a reload, another tab);
//  4. it opens on a phone, in a chat the person isn't looking at, or for a file it can't show (a picture, a Word file);
//  5. the chip can't open it again.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import { XLSX_TYPE, closePanel, closedPanel, fileSaved, openPanel, panelKind, panelKindOf } from './side-panel'
import type { PanelFile } from './side-panel'

const page: PanelFile = { fileId: 'f_page', name: 'numbers.html', contentType: 'text/html', bytes: 10 }
const sheet: PanelFile = { fileId: 'f_sheet', name: 'numbers.csv', contentType: 'text/csv', bytes: 10 }
const picture: PanelFile = { fileId: 'f_pic', name: 'refunds.svg', contentType: 'image/svg+xml', bytes: 10 }
const pdf: PanelFile = { fileId: 'f_pdf', name: 'report.pdf', contentType: 'application/pdf', bytes: 10 }
const word: PanelFile = { fileId: 'f_doc', name: 'brief.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: 10 }
const deck: PanelFile = { fileId: 'f_deck', name: 'q3.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', bytes: 10 }

test('the kinds: a page, a sheet (CSV or Excel), a PDF, Markdown, and code for JSON and plain text; pictures, Word, PowerPoint and anything else none', () => {
  const kinds = Object.fromEntries(['text/html', 'text/csv', XLSX_TYPE, 'application/pdf', 'text/markdown', 'application/json', 'text/plain',
    'image/png', 'image/svg+xml', word.contentType, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/zip', 'text/html; charset=utf-8', ''].map(t => [t, panelKind(t)]))
  expect(kinds).toEqual({
    'text/html': 'page', 'text/csv': 'sheet', [XLSX_TYPE]: 'sheet', 'application/pdf': 'pdf', 'text/markdown': 'markdown', 'application/json': 'code', 'text/plain': 'code',
    'image/png': null, 'image/svg+xml': null, [word.contentType]: null, 'application/vnd.openxmlformats-officedocument.presentationml.presentation': null,
    'application/zip': null, 'text/html; charset=utf-8': null, '': null,
  })
})

test("a deck shows as slides only once its preview is ready (pages above 0); before that, or with none, it's a download", () => {
  expect(panelKindOf({ ...deck, previewPages: 12 })).toBe('slides')
  expect(panelKindOf({ ...deck, previewPages: 0 })).toBeNull()
  expect(panelKindOf(deck)).toBeNull()
  // Pages never make another type a deck.
  expect(panelKindOf({ ...pdf, previewPages: 3 })).toBe('pdf')
  expect(panelKindOf({ ...word, previewPages: 3 })).toBeNull()
  expect(fileSaved(closedPanel(), { chatId: 'c1', viewing: 'c1', phone: false, turnId: 't-deck', file: deck }).open).toBeNull()
  const ready = { ...deck, previewPages: 6 }
  expect(fileSaved(closedPanel(), { chatId: 'c1', viewing: 'c1', phone: false, turnId: 't-deck', file: ready }).open).toEqual({ chatId: 'c1', file: ready })
  expect(openPanel(closedPanel(), 'c1', deck).open, "the card can't open a deck with no preview").toBeNull()
})

describe('fileSaved', () => {
  const live = (file: PanelFile, o: { viewing?: string | null; phone?: boolean; turnId?: string } = {}) =>
    ({ chatId: 'c1', viewing: o.viewing === undefined ? 'c1' : o.viewing, phone: o.phone ?? false, turnId: o.turnId ?? `t-${file.fileId}`, file })

  test.each([
    ['a page', page, {}, true],
    ['a sheet', sheet, {}, true],
    ['a picture (it shows under the answer)', picture, {}, false],
    ['a PDF', pdf, {}, true],
    ['a Word file (it stays a download)', word, {}, false],
    ['a page on a phone', page, { phone: true }, false],
    ['a page of a chat the person has left', page, { viewing: 'c2' }, false],
    ['a page while another page of the app is open', page, { viewing: null }, false],
  ] as const)('%s: opens by itself is %s', (_what, file, o, opens) => {
    const s = fileSaved(closedPanel(), live(file, o))
    expect(s.open?.file ?? null).toEqual(opens ? file : null)
  })

  test('opens once per file: closed, the same file never opens it by itself again, a new one does, and the chip still does', () => {
    let s = fileSaved(closedPanel(), live(page))
    s = closePanel(s)
    expect(fileSaved(s, live(page)).open).toBeNull()
    s = fileSaved(s, live(sheet))
    expect(s.open?.file).toEqual(sheet)
    s = openPanel(closePanel(s), 'c1', page)
    expect(s.open).toEqual({ chatId: 'c1', file: page })
    expect(fileSaved(fileSaved(closedPanel(), live(page, { turnId: 't1' })), live(sheet, { turnId: 't1' })).open?.file, 'an answer that saves two opens on its first').toEqual(page)
    expect(openPanel(closedPanel(), 'c1', word).open, 'the chip opens only what the panel can show').toBeNull()
  })

  test('closed while its answer is still being written, a later file of that answer doesn\'t open it again; the next answer\'s does', () => {
    const s = closePanel(fileSaved(closedPanel(), live(page, { turnId: 't1' })))
    expect(fileSaved(s, live(sheet, { turnId: 't1' })).open).toBeNull()
    expect(fileSaved(s, live(sheet, { turnId: 't2' })).open?.file).toEqual(sheet)
  })
})

// On the store: the same rule fed by the run's live frames.
let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const ASK = "Make a dashboard of this week's numbers"
const DASHBOARD = 'weekly-numbers-dashboard.html'

/** The store on a fresh demo agent. `before` runs on the agent first, as another tab would before this one loads. */
async function load(before?: (mock: MockAgent) => Promise<void>) {
  vi.resetModules()
  const { agent } = await import('../agent')
  const mock = agent as unknown as MockAgent
  await mock.preload()
  await before?.(mock)
  // After `before`: the run code imports the store (the card store reads it), and the store must start on what `before` left.
  const store = await import('./store')
  await import('../screens/chat/run') // the store loads it with the first send; warm, so a fake clock never waits on it
  return { mock, ui: () => store.useUi.getState() }
}

describe('the store', () => {
  test('a page the agent saves in this tab\'s run opens the panel on it, once; closed, it stays closed', async () => {
    const l = await load()
    void l.ui().ask(ASK)
    await vi.advanceTimersByTimeAsync(60_000)
    const chatId = l.ui().chatId!
    expect(l.ui().sidePanel.open).toMatchObject({ chatId, file: { name: DASHBOARD, contentType: 'text/html' } })
    expect(l.ui().sidePanel.auto, 'the sheet saved with it is opened from its chip, not by itself').toHaveLength(1)
    l.ui().closeSidePanel()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(l.ui().sidePanel.open).toBeNull()
  })

  test('a page saved for a question sent into a live run, before the send came back, opens the panel once the send names its turn', async () => {
    const l = await load()
    const real = l.mock.send.bind(l.mock)
    // The agent takes the second question at once, but its answer to the send is slow: the run's frames for that turn
    // reach this tab first.
    vi.spyOn(l.mock, 'send').mockImplementation(async (chatId, input) => {
      const result = await real(chatId, input)
      if (input.text === ASK) await new Promise(r => setTimeout(r, 10 * 60_000))
      return result
    })
    void l.ui().ask('Which orders are stuck over 3 days?')
    while (!l.ui().runs[l.ui().chatId!]?.runId) await vi.advanceTimersByTimeAsync(10)
    const chatId = l.ui().chatId!
    void l.ui().ask(ASK)
    let early = false
    while (!early) {
      await vi.advanceTimersByTimeAsync(100)
      early = l.ui().views[chatId]?.files.some(f => f.name === DASHBOARD) ?? false
    }
    expect(l.ui().sidePanel.open, 'not before the send names the turn').toBeNull()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(l.ui().sidePanel.open).toMatchObject({ chatId, file: { name: DASHBOARD } })
  })

  test('full screen belongs to the file it was set on: opening another chat\'s or another file\'s panel, by hand or by itself, leaves it', async () => {
    const l = await load()
    const page = (fileId: string) => ({ fileId, name: `${fileId}.html`, contentType: 'text/html', bytes: 10 })
    l.ui().openSidePanel('chat-a', page('f_a'))
    l.ui().setPanelFull(true)
    l.ui().openSidePanel('chat-a', page('f_a'))
    expect(l.ui().panelFull, 'the same file again stays full').toBe(true)
    l.ui().openSidePanel('chat-b', page('f_a'))
    expect(l.ui().panelFull, 'another chat').toBe(false)
    l.ui().setPanelFull(true)
    l.ui().openSidePanel('chat-b', page('f_b'))
    expect(l.ui().panelFull, 'another file').toBe(false)
    // Full on a file, then a new chat's answer saves a page and opens the panel by itself: it opens beside the chat.
    l.ui().setPanelFull(true)
    void l.ui().ask(ASK)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(l.ui().sidePanel.open).toMatchObject({ file: { name: DASHBOARD } })
    expect(l.ui().panelFull).toBe(false)
  })

  test('a page an answer saved before this tab followed its run (the run replays from its first frame) doesn\'t open it', async () => {
    const l = await load(async mock => {
      await mock.createChat({ id: 'other-tab', title: 'From another tab' })
      const sent = await mock.send('other-tab', { clientTurnKey: 'other-tab-key-01', text: ASK, model: 'opus' })
      // A second question keeps the run live after the first answer saved its files.
      await mock.send('other-tab', { clientTurnKey: 'other-tab-key-02', text: 'Which orders are stuck over 3 days?', model: 'opus', priority: 'later' })
      let saved = false
      const off = mock.attach(sent.runId, f => { if (f.event.type === 'file') saved = true })
      while (!saved) await vi.advanceTimersByTimeAsync(100)
      off()
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(l.ui().views['other-tab']?.files.map(f => f.name), 'the run was followed and its files replayed').toContain(DASHBOARD)
    expect(l.ui().sidePanel).toEqual(closedPanel())
  })
})
