// A Library file deleted or restored while tasks are open. Ways it could fail, written first:
//  - an open task keeps the picture until a reload, or only the newest page of its thread follows;
//  - only the tab that deleted it follows, or a restore brings it back in one tab and not in another;
//  - a thread's page that was on its way when the file was deleted lands after the notice and brings the picture back, or
//    a page asked for later is overruled by an old notice;
//  - the side panel goes on showing, and offering, a file that is gone; or it closes on another file;
//  - every chat draws again though it shows none of the files.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MockAgent } from '../agent/mock'
import type { LiveHandlers } from '../agent/types'
import type { TurnFile } from '../../shared/contract/runs'

vi.mock('../screens/chat/markdown', async real => ({ ...await real<typeof import('../screens/chat/markdown')>(), preloadMarkdown: async () => {} }))
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** One tab: the store over a demo client of its own, with what it handed `agent.live`. */
async function tab() {
  vi.resetModules()
  const { agent } = await import('../agent')
  const live = vi.spyOn(agent, 'live')
  const store = await import('./store')
  await import('../screens/chat/run')
  await import('../screens/chat/card-fold')
  await import('../screens/chat/card-code')
  await (agent as unknown as MockAgent).preload()
  const ui = () => store.useUi.getState()
  return {
    mock: agent as unknown as MockAgent, ui, on: live.mock.calls[0]![0] as LiveHandlers,
    deleted: (id: string) => ui().history[id]!.files.filter(f => f.deleted).map(f => f.fileId),
  }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const AT = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
const T = 't_AAAAAAAAAAAAAAAAAAAAAA'
const [A, B, C] = ['f_AAAAAAAAAAAAAAAAAAAAAA', 'f_BBBBBBBBBBBBBBBBBBBBBB', 'f_CCCCCCCCCCCCCCCCCCCCCC']
const file = (fileId: string, over: Partial<TurnFile> = {}): TurnFile => ({ turnId: T, fileId, name: `${fileId.slice(2, 4)}.png`, bytes: 1, contentType: 'image/png', ...over })
const page = (id: string, files: TurnFile[], next: string | null = null, pos = 1) => ({
  chat: { id, title: 't', customTitle: null, pinned: false, deleted: false, at: AT, rev: 1, running: false, openedAt: null },
  messages: [{ id: `${T}.${pos}`, role: 'user' as const, text: 'm', turnId: T, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos, at: AT }],
  files, nextCursor: next, runs: [],
})

test('every open tab marks it in every task it holds, older pages included, and a restore takes the mark off; other tasks stay as they are', async () => {
  for (const t of [await tab(), await tab()]) {
    const [id, other] = t.mock.allChatIds() as [string, string]
    vi.spyOn(t.mock, 'getChat').mockResolvedValueOnce(page(id, [file(B)], 'older', 2)).mockResolvedValueOnce(page(id, [file(A)])).mockResolvedValueOnce(page(other, [file(C)]))
    t.ui().loadHistory(id)
    await settle()
    t.ui().loadHistory(id, true)
    await settle()
    t.ui().loadHistory(other)
    await settle()
    const before = t.ui().history[other]
    t.on.filesMarked({ ids: [A, B], deleted: true })
    expect(t.deleted(id)).toEqual([A, B])
    expect(t.ui().history[other]).toBe(before)
    t.on.filesMarked({ ids: [A], deleted: false })
    expect(t.ui().history[id]!.files).toEqual([file(A), file(B, { deleted: true })])
  }
})

test("a page asked for before the notice can't bring the file back; one asked for after it says how things are now", async () => {
  const t = await tab()
  const id = t.mock.allChatIds()[0]!
  let land!: (p: ReturnType<typeof page>) => void
  vi.spyOn(t.mock, 'getChat').mockImplementationOnce(() => new Promise(r => { land = r as typeof land })).mockResolvedValueOnce(page(id, [file(A)]))
  t.ui().loadHistory(id)
  await vi.advanceTimersByTimeAsync(50)
  t.on.filesMarked({ ids: [A], deleted: true })
  land(page(id, [file(A), file(B)]))
  await settle()
  expect(t.deleted(id)).toEqual([A])
  // Restored in a gap no notice reached: the thread is read again after it, and the page is right.
  await vi.advanceTimersByTimeAsync(50)
  t.on.caughtUp()
  t.ui().loadHistory(id)
  await settle()
  expect(t.deleted(id)).toEqual([])
})

test('the side panel closes on a file that is deleted, and stays on any other', async () => {
  const t = await tab()
  const sheet = { fileId: A, name: 'a.csv', contentType: 'text/csv', bytes: 1 }
  t.ui().openSidePanel('c1', sheet)
  t.on.filesMarked({ ids: [B], deleted: true })
  t.on.filesMarked({ ids: [A], deleted: false })
  expect(t.ui().sidePanel.open?.file).toEqual(sheet)
  t.on.filesMarked({ ids: [A], deleted: true })
  expect(t.ui().sidePanel.open).toBeNull()
})

test('the demo: the prints an answer just made leave its live thread on the Delete of the card, stay gone when the thread is read again, and come back on a restore', async () => {
  const t = await tab()
  void t.ui().ask('Make ten Riviera prints')
  await vi.advanceTimersByTimeAsync(60_000)
  const id = t.ui().chatId!
  const live = () => t.ui().views[id]!.files.filter(f => f.deleted).map(f => f.fileId)
  expect(t.ui().views[id]!.files).toHaveLength(10)
  void t.ui().ask('Delete three of the prints from the Library')
  await vi.advanceTimersByTimeAsync(60_000)
  const card = (await t.mock.questions()).find(q => q.chatId === id)!
  expect(card.libraryDelete!.files).toHaveLength(3)
  const ids = card.libraryDelete!.files.map(f => f.id)
  expect(live()).toEqual([])
  await t.mock.answerQuestion(card.id, 'Delete')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(live()).toEqual(ids)
  expect((await t.mock.getChat(id)).files.filter(f => f.deleted).map(f => f.fileId)).toEqual(ids)
  await t.mock.restoreFiles(ids)
  expect(live()).toEqual([])
  expect((await t.mock.getChat(id)).files.some(f => f.deleted)).toBe(false)
})
