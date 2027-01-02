// @vitest-environment jsdom
// A routine run opened from Last runs, rendered against a fake client. Ways it could break, written first:
//  - the report shows upside down, the routine's prompt shows as if someone asked it, or a working note shows as the report;
//  - there's a box to type in (the run is the team's, read-only);
//  - a failed read says nothing, or Try again doesn't read again;
//  - "Show earlier" drops the page shown, or puts the older one after it;
//  - Ask about this is offered for a run with no words, or hands over anything but the report;
//  - a step line offers its steps to someone route 33 would refuse them to;
//  - a saved file's row offers no way to it, or Open doesn't ask for its preview; a drafted
//    approval shows no status, or not in the card's own words (a teammate's card reads as the viewer's), or a card the
//    report draws in full is listed again as a row;
//  - a file deleted while the run is being read comes back with the older answer;
//  - a run's drafts each take a row at full width, or are counted as what it saved, or can't be reached;
//  - the header's chips count anything but the run's own approvals and files, or its meta line drops how long it took.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { RoutineRunChat, StoredMessage } from '../agent/types'

const fake = vi.hoisted(() => ({
  routineRunChat: vi.fn(), go: vi.fn(), changed: 0,
  filePreviewUrl: (id: string) => `/api/library/${id}/preview`,
  taskFileUrl: (id: string) => `/api/files/${id}`,
}))
vi.mock('../agent', () => ({
  agent: {
    me: () => ({ memberId: 'm_Me' }),
    routineRunChat: fake.routineRunChat,
    filePreviewUrl: fake.filePreviewUrl,
    taskFileUrl: fake.taskFileUrl,
  },
}))
// The chat's part renderer is the chat's own (its tests are in chat/): here a part is its words.
vi.mock('./chat/Parts', () => ({
  AgentPart: ({ part }: { part: { type: string; text?: string } }) => createElement('p', { 'data-part': part.type }, part.text ?? part.type),
}))
const DATA = vi.hoisted(() => ({ tools: { details: {}, catalog: [], channels: [] }, people: { members: [{ id: 'm_Dana', name: 'Dana Kim' }] } }))
vi.mock('../state/store', () => ({ useUi: (pick: (s: { phone: boolean; go: unknown }) => unknown) => pick({ phone: false, go: fake.go }), useCtx: () => ({ data: DATA }), useAgentData: () => DATA }))
vi.mock('../state/store-hooks', () => ({ useChanged: () => fake.changed }))
vi.mock('@/ui/sheet', () => ({ SheetTitle: (p: { children: unknown }) => createElement('h2', null, p.children as never) }))

const { RoutineRun } = await import('./RoutineRun')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await import('./chat/ImageWindow')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = { iso: new Date(0).toISOString(), ms: 0 }
const where = (pos: number) => ({ turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', pos, at })
const said = (pos: number, text: string): StoredMessage => ({ id: `a${pos}`, role: 'agent', part: { type: 'text', text }, trace: 'r_x', ...where(pos) })
const prompt: StoredMessage = { id: 'u0', role: 'user', text: 'Compare each payout with Xero', ...where(0) }
/** A row between two of the run's turns. */
const between = (pos: number): StoredMessage => ({ id: `e${pos}`, role: 'event', text: '', ...where(pos) })
const page = (messages: StoredMessage[], nextCursor: string | null = null): RoutineRunChat => ({ messages, files: [], nextCursor })
const LINE = { key: 'k', when: 'Today at 6:00 AM', text: 'Found a gap', outcome: 'done' as const, kind: 'plain' as const, chatId: 'rc_AAAAAAAAAAAAAAAAAAAAAA' }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let asked: string[]
beforeEach(() => {
  fake.routineRunChat.mockReset(); fake.changed = 0; asked = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })

const flush = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
const show = async (line: typeof LINE & { trace?: string } = LINE) => {
  act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Amazon payout check', chatId: line.chatId, line, heading: { current: null }, onBack: () => {}, onAsk: (q: string) => { asked.push(q) } })))
  await flush()
}
/** A button by its words (an icon's ligature name is in its text too, before them). */
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim().endsWith(name))
const report = () => [...host.querySelectorAll('[data-run-report] [data-part]')].map(p => p.textContent)

describe('RoutineRun', () => {
  test("the run's report, oldest first, under its time and outcome; no prompt and nowhere to type", async () => {
    fake.routineRunChat.mockResolvedValue(page([said(4, 'It can be claimed back.'), between(3), said(2, 'The payout is $1,240 short.'), said(1, 'Plain JS needed.'), prompt]))
    await show()
    expect(fake.routineRunChat).toHaveBeenCalledWith('rt_a', LINE.chatId)
    expect(host.querySelector('[data-run-meta]')?.textContent).toBe('Today at 6:00 AM. Finished')
    expect(report()).toEqual(['The payout is $1,240 short.', 'It can be claimed back.'])
    expect(host.textContent).not.toContain('Compare each payout with Xero')
    expect(host.textContent).not.toContain('Plain JS')
    expect(host.querySelector('textarea, input, [contenteditable]')).toBeNull()

    act(() => button('Ask about this')!.click())
    expect(asked).toEqual(['The payout is $1,240 short.\n\nIt can be claimed back.'])
  })

  test('while the run is read only its placeholder shows, in a box of its own the report never moves', async () => {
    let answer: (p: RoutineRunChat) => void = () => {}
    fake.routineRunChat.mockImplementation(() => new Promise(r => { answer = r }))
    act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Amazon payout check', chatId: LINE.chatId, line: LINE, heading: { current: null }, onBack: () => {}, onAsk: () => {}, onSteps: () => {} })))
    await flush()
    const waiting = host.querySelector('[data-run-loading]')!.parentElement!
    expect(host.textContent).not.toContain('Your team can read this run.')
    const steps = () => [...host.querySelectorAll('button')].filter(b => b.textContent!.includes('Steps'))
    expect(steps()).toHaveLength(0)
    answer(page([said(1, 'All matched.')]))
    await flush()
    expect(report()).toEqual(['All matched.'])
    expect(waiting.isConnected).toBe(false)
    expect(steps()).toHaveLength(1)
    expect(host.textContent).toContain('Your team can read this run.')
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
    fake.routineRunChat.mockResolvedValueOnce(page([said(3, 'newer'), between(2)], 'cur1')).mockResolvedValueOnce(page([said(1, 'older')]))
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

describe('RoutineRun: files and approvals', () => {
  const FILE = { turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'Reorder list.csv', bytes: 2048, contentType: 'text/csv' }
  const CARD = {
    id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'exact', state: 'approved', title: 'Purchase order to Alder Textiles', lines: ['Summit Fleece in M and S'],
    tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_A', askedAt: at, serverNow: at,
    can: { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'person',
  }

  test('each saved file is a row with one Open, which asks for its preview; each drafted approval shows its status and opens Approvals', async () => {
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'I drafted one order.')]), files: [FILE], approvals: [CARD] })
    const previews: unknown[] = []
    act(() => root.render(createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: { ...LINE, durationMs: 3 * 60_000 }, heading: { current: null },
      preview: null, onPreview: (f: unknown) => { previews.push(f) }, onBack: () => {}, onAsk: () => {},
    })))
    await flush()
    expect(host.querySelector('[data-run-meta]')?.textContent).toBe('Today at 6:00 AM. Finished. Took 3 min')
    expect([...host.querySelectorAll('[data-run-chips] > *')].map(c => c.textContent)).toEqual(['Drafted 1 approval', 'Saved 1 file'])
    const file = host.querySelector('[data-run-file]')!
    expect([...file.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Open Reorder list.csv'])
    expect(file.textContent).toContain('CSV sheet, 2 KB')
    expect(host.querySelector('#run-files')!.parentElement!.textContent).toBe('Saved FilesIn Library')
    act(() => file.querySelector<HTMLButtonElement>('button')!.click())
    expect(previews).toEqual([FILE])
    const approval = host.querySelector('[data-run-approval]')!
    expect(approval.textContent).toContain('Purchase order to Alder Textiles')
    expect(approval.textContent).toContain('Approved')
    act(() => [...approval.querySelectorAll('button')].find(b => b.textContent?.includes('Open in Approvals'))!.click())
    expect(fake.go).toHaveBeenCalledWith('approvals')
  })

  test("each drafted approval says where it got to in the card's words, and whose it is when it's a teammate's", async () => {
    const sent = { ...CARD, id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', state: 'sent', title: 'Post to #buying in Slack', askedBy: 'm_Me', result: 'Sent.' }
    const dana = { ...CARD, id: 'ac_CCCCCCCCCCCCCCCCCCCCCC', state: 'waiting', title: 'Refund order 4838', askedBy: 'm_Dana' }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Drafted two.')]), approvals: [sent, dana] })
    act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null }, onBack: () => {}, onAsk: () => {} })))
    await flush()
    expect([...host.querySelectorAll('[data-run-approval-kicker]')].map(k => k.textContent)).toEqual(['Done', 'Waiting for Dana Kim'])
    expect(host.querySelector('[data-run-approval-kicker]')!.className).toContain('text-success')
  })

  test("a change that went out without a card is listed as a change, never as a drafted approval nothing was sent for", async () => {
    const change = { ...CARD, id: 'ac_DDDDDDDDDDDDDDDDDDDDDD', state: 'sent', title: 'Tag order 1042', askedBy: 'm_Me', unasked: true }
    const failed = { ...change, id: 'ac_EEEEEEEEEEEEEEEEEEEEEE', state: 'failed', title: 'Tag order 1043' }
    const render = async (approvals: unknown[]) => {
      fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Tagged the big orders.')]), approvals })
      act(() => root.unmount()); root = createRoot(host)
      act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Tag big orders', chatId: LINE.chatId, line: LINE, heading: { current: null }, onBack: () => {}, onAsk: () => {} })))
      await flush()
    }
    await render([change, failed])
    expect([...host.querySelectorAll('[data-run-chips] > *')].map(c => c.textContent)).toEqual(['Made 1 change'])
    expect(host.textContent).not.toContain('Nothing is sent until someone approves')
    expect(host.querySelector('#run-approvals')).toBeNull()
    expect([...host.querySelectorAll('section[aria-labelledby="run-changes"] [data-run-approval-kicker]')].map(k => k.textContent)).toEqual(['Done', "Didn't go out"])
    await render([change, CARD])
    expect([...host.querySelectorAll('[data-run-chips] > *')].map(c => c.textContent)).toEqual(['Drafted 1 approval', 'Made 1 change'])
    expect(host.querySelector('section[aria-labelledby="run-approvals"]')?.textContent).toContain('Purchase order to Alder Textiles')
    expect(host.querySelector('section[aria-labelledby="run-approvals"]')?.textContent).not.toContain('Tag order 1042')
  })

  test('a card the report draws in full is drawn once: no row for it under Drafted approvals', async () => {
    const asked: StoredMessage = { id: 'a2', role: 'agent', part: { type: 'ask', actionId: CARD.id }, trace: 'r_x', ...where(2) }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'I need your approval for one order.'), asked]), approvals: [CARD] })
    act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null }, onBack: () => {}, onAsk: () => {} })))
    await flush()
    expect(host.querySelectorAll('[data-part="ask"]')).toHaveLength(1)
    expect(host.querySelector('[data-run-approval]')).toBeNull()
    expect(host.querySelector('#run-approvals')).toBeNull()
  })

  test('a saved picture is a row with one Open and no picture drawn in it, as a document is', async () => {
    const SVG = { ...FILE, fileId: 'f_BBBBBBBBBBBBBBBBBBBBBB', name: 'refunds-by-product.svg', contentType: 'image/svg+xml', bytes: 2020 }
    const PDF = { ...FILE, fileId: 'f_CCCCCCCCCCCCCCCCCCCCCC', name: 'weekly-summary.pdf', contentType: 'application/pdf', bytes: 2341 }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Saved the picture.')]), files: [SVG] })
    act(() => root.render(createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null },
      preview: null, onPreview: () => {}, onBack: () => {}, onAsk: () => {},
    })))
    await flush()
    const picture = host.querySelector('[data-run-file]')!
    expect([...picture.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Open refunds-by-product.svg'])
    expect(picture.querySelector('img')).toBeNull()

    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Saved both.')]), files: [SVG, PDF] })
    act(() => root.unmount()); root = createRoot(host)
    const previews: unknown[] = []
    act(() => root.render(createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null },
      preview: null, onPreview: (f: unknown) => { previews.push(f) }, onBack: () => {}, onAsk: () => {},
    })))
    await flush()
    const rows = [...host.querySelectorAll('[data-run-file]')]
    expect([...rows[1]!.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Open weekly-summary.pdf'])
    act(() => rows[1]!.querySelector<HTMLButtonElement>('button')!.click())
    expect(previews).toEqual([PDF])
  })

  test('a file deleted from the Library has no row and no count, its preview closes, and one line says it is gone', async () => {
    const PDF = { ...FILE, fileId: 'f_CCCCCCCCCCCCCCCCCCCCCC', name: 'weekly-summary.pdf', contentType: 'application/pdf', bytes: 2341 }
    const PNG = { ...FILE, fileId: 'f_EEEEEEEEEEEEEEEEEEEEEE', name: 'shot.png', contentType: 'image/png', bytes: 10, deleted: true as const }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Saved three.')]), files: [FILE, { ...PDF, deleted: true }, PNG] })
    const previews: unknown[] = []
    act(() => root.render(createElement(TooltipProvider, null, createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null },
      preview: PDF, onPreview: (f: unknown) => { previews.push(f) }, onBack: () => {}, onAsk: () => {},
    }))))
    await flush()
    expect(host.querySelectorAll('[data-run-file]')).toHaveLength(1)
    expect([...host.querySelectorAll('[data-run-chips] > *')].map(c => c.textContent)).toEqual(['Saved 1 file'])
    expect(host.querySelector('[data-files-deleted]')?.textContent).toBe('1 image and 1 file deleted')
    expect(host.textContent).not.toContain('weekly-summary.pdf')
    expect(new Set(previews)).toEqual(new Set([null]))
  })

  test("a run's results are its rows, in the order the agent chose, and its drafts one closed row under them", async () => {
    const png = (n: string, pick?: number) => ({ ...FILE, fileId: `f_${n.repeat(22)}`, name: `${n}.png`, contentType: 'image/png', bytes: 10, ...(pick === undefined ? {} : { pick }) })
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Made two banners.')]), files: [png('A', 0), png('B', 2), FILE, png('C', 1), png('D', 0), { ...png('E', 0), deleted: true }] })
    act(() => root.render(createElement(TooltipProvider, null, createElement(RoutineRun, { routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null }, onBack: () => {}, onAsk: () => {} }))))
    await flush()
    const images = (list: string) => [...host.querySelectorAll(`${list} img`)].map(i => i.getAttribute('src'))
    expect([...host.querySelectorAll('[data-run-file]')].map(r => r.querySelector('button')!.getAttribute('aria-label'))).toEqual(['Open C.png', 'Open B.png', `Download ${FILE.name}`])
    expect([...host.querySelectorAll('[data-run-chips] > *')].map(c => c.textContent)).toEqual(['Saved 3 files'])
    const row = host.querySelector<HTMLButtonElement>('[data-drafts] > button')!
    expect(row.textContent).toContain('Show 2 drafts')
    expect(images('[data-drafts]')).toEqual([])
    act(() => row.click())
    expect(images('[data-drafts]')).toEqual(['A', 'D'].map(n => `/api/files/f_${n.repeat(22)}`))
    expect(host.querySelector('button[aria-label="Download A.png"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label^="Edit "]')).toBeNull()
  })

  test("a chart the report drew is a row by its title, from this report, and Open asks for its preview", async () => {
    const chart = { ...FILE, fileId: 'f_DDDDDDDDDDDDDDDDDDDDDD', name: 'Revenue by day.chart.md', contentType: 'text/markdown', bytes: 277 }
    const note = { ...FILE, fileId: 'f_EEEEEEEEEEEEEEEEEEEEEE', name: 'notes.md', contentType: 'text/markdown', bytes: 2000 }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Sales rose.')]), files: [note, chart] })
    const previews: unknown[] = []
    act(() => root.render(createElement(RoutineRun, { routineId: 'rt_a', name: 'Weekly numbers report', chatId: LINE.chatId, line: LINE, preview: null, onPreview: f => { previews.push(f) }, heading: { current: null }, onBack: () => {}, onAsk: () => {} })))
    await flush()
    const rows = [...host.querySelectorAll('[data-run-file]')]
    expect(rows.map(r => [...r.querySelectorAll('span > span')].map(s => s.textContent))).toEqual([['notes.md', 'Markdown, 2 KB'], ['Revenue by day', 'Chart, from this report']])
    expect(host.querySelector('[data-run-chips]')!.textContent).toBe('Saved 1 file')
    const open = rows[1]!.querySelector('button')!
    expect(open.getAttribute('aria-label')).toBe('Open Revenue by day')
    act(() => open.click())
    expect(previews).toEqual([chart])
  })

  test('Saved Files says "In Library" only when the Library lists one of them: it leaves drafts out', async () => {
    const note = async (...picks: number[]) => {
      fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Made banners.')]), files: picks.map((pick, i) => ({ ...FILE, fileId: `f_${'ABC'[i]!.repeat(22)}`, name: `${i}.png`, contentType: 'image/png', pick })) })
      act(() => root.unmount()); root = createRoot(host)
      act(() => root.render(createElement(TooltipProvider, null, createElement(RoutineRun, { routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null }, onBack: () => {}, onAsk: () => {} }))))
      await flush()
      return host.querySelector('#run-files')!.parentElement!.textContent
    }
    expect(await note(0, 0)).toBe('Saved Files')
    expect(await note(0, 1)).toBe('Saved FilesIn Library')
  })

  test.each(['before', 'after'] as const)('a file deleted while the run is first read stays gone when the read after the notice answers %s the first one', async when => {
    const reads: ((p: RoutineRunChat) => void)[] = []
    fake.routineRunChat.mockImplementation(() => new Promise(r => { reads.push(r) }))
    await show()
    fake.changed = 1
    await show()
    expect(reads).toHaveLength(2)
    const old = () => reads[0]!({ ...page([said(1, 'Saved one.')]), files: [FILE] })
    const now = () => reads[1]!({ ...page([said(1, 'Saved one.')]), files: [{ ...FILE, deleted: true }] })
    for (const answer of when === 'before' ? [now, old] : [old, now]) { answer(); await flush() }
    expect(report()).toEqual(['Saved one.'])
    expect(host.querySelectorAll('[data-run-file]')).toHaveLength(0)
    expect(host.querySelector('[data-files-deleted]')?.textContent).toBe('1 file deleted')
  })

  test('a read after a notice that fails leaves the run as it was shown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fake.routineRunChat.mockResolvedValueOnce(page([said(1, 'All matched.')])).mockRejectedValueOnce(new Error('down'))
    await show()
    fake.changed = 1
    await show()
    expect(warn).toHaveBeenCalled()
    expect(report()).toEqual(['All matched.'])
    warn.mockRestore()
  })

  test("a saved video is a row with one Open, and reads no bytes of it until then", async () => {
    const MP4 = { ...FILE, fileId: 'f_DDDDDDDDDDDDDDDDDDDDDD', name: 'trail-shell-reel.mp4', contentType: 'video/mp4', bytes: 82_000 }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Saved the video.')]), files: [MP4] })
    act(() => root.render(createElement(TooltipProvider, null, createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null },
      preview: null, onPreview: () => {}, onBack: () => {}, onAsk: () => {},
    }))))
    await flush()
    const row = host.querySelector('[data-run-file]')!
    // The row reads no bytes of it; the viewer does, once Open asks.
    expect(row.querySelector('video')).toBeNull()
    expect([...row.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))).toEqual(['Open trail-shell-reel.mp4'])
  })

  test('Open on a saved video opens the player with Download, and only then is its address asked for', async () => {
    // jsdom has neither, and the viewer measures itself with both.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const MP4 = { ...FILE, fileId: 'f_DDDDDDDDDDDDDDDDDDDDDD', name: 'trail-shell-reel.mp4', contentType: 'video/mp4', bytes: 82_000 }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Saved the video.')]), files: [MP4] })
    act(() => root.render(createElement(TooltipProvider, null, createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null },
      preview: null, onPreview: () => {}, onBack: () => {}, onAsk: () => {},
    }))))
    await flush()
    expect(document.body.innerHTML).not.toContain(`/api/files/${MP4.fileId}`)
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Open trail-shell-reel.mp4"]')!.click())
    await act(async () => { await vi.dynamicImportSettled() })
    const player = document.querySelector('[role="dialog"][aria-label="Video: trail-shell-reel.mp4"]')!
    expect(player.querySelector('video source')?.getAttribute('src')).toBe(`/api/files/${MP4.fileId}#t=0.001`)
    expect(player.querySelector('button[aria-label="Download trail-shell-reel.mp4"]')).not.toBeNull()
  })

  test('a file no window shows has Download in its row instead of Open', async () => {
    const ZIP = { ...FILE, fileId: 'f_FFFFFFFFFFFFFFFFFFFFFF', name: 'photos.zip', contentType: 'application/zip', bytes: 82_000 }
    fake.routineRunChat.mockResolvedValue({ ...page([said(1, 'Saved the photos.')]), files: [ZIP] })
    act(() => root.render(createElement(RoutineRun, {
      routineId: 'rt_a', name: 'Restock planner', chatId: LINE.chatId, line: LINE, heading: { current: null },
      preview: null, onPreview: () => {}, onBack: () => {}, onAsk: () => {},
    })))
    await flush()
    expect([...host.querySelectorAll('[data-run-file] button')].map(b => b.getAttribute('aria-label'))).toEqual(['Download photos.zip'])
  })
})
