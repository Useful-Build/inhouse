// @vitest-environment jsdom
// When a tab left open across a release reloads itself. Ways it could fail, written first: words typed, a file, an
// answer on its way, a write not yet saved or a dialog is lost to the reload; a tab with no commit of its own reloads;
// a build that never arrives reloads the tab again and again; a write waiting its turn (behind another, that one's read
// after it, or the schemas) is never sent; an Undo goes with its toast.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { HttpAgent } from './agent/http/client'
import { reads, record, server } from './agent/http/testing/fake-server'
import type { Routes } from './agent/http/testing/fake-server'
import { Transport } from './agent/http/transport'
import { holdReload, newerRelease, noteRelease } from './release'
import { IDLE_MS, installReleaseReload } from './shell/release-reload'
import { dropFile, keepFile } from './state/pending-files'
import { useUi } from './state/store'
import { RELEASE_HEADER } from '../shared/release-header'

let stop: () => void
const reload = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  useUi.setState({ chatDraft: '', todayDraft: '', runs: {} })
  noteRelease('test')
  reload.mockReset()
  stop = installReleaseReload(reload)
})
afterEach(() => { stop(); vi.useRealTimers(); document.body.innerHTML = '' })
const wait = (ms = IDLE_MS + 10_000) => vi.advanceTimersByTime(ms)

test('a newer build reloads the tab once it is left alone, and only once for that build', () => {
  noteRelease('b2')
  wait(IDLE_MS - 10_000)
  expect(reload).not.toHaveBeenCalled()
  wait()
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
  noteRelease('b3')
  wait()
  expect(reload).toHaveBeenCalledTimes(2)
  noteRelease('b2')
  wait()
  expect(reload).toHaveBeenCalledTimes(2)
})

test('somebody moving keeps the tab; a hidden one reloads at once', () => {
  noteRelease('b2')
  for (let i = 0; i < 10; i++) { window.dispatchEvent(new Event('keydown')); wait(IDLE_MS / 2) }
  expect(reload).not.toHaveBeenCalled()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test.each<[string, string | null]>([['the tab’s own build', 'test'], ['a build with no commit', 'dev'], ['no header', null]])('%s reloads nothing', (_, id) => {
  noteRelease(id)
  wait()
  expect(reload).not.toHaveBeenCalled()
})

test.each<[string, () => () => void]>([
  ['words in the composer', () => { useUi.setState({ chatDraft: 'Hello' }); return () => useUi.setState({ chatDraft: '' }) }],
  ['words in Today’s composer', () => { useUi.setState({ todayDraft: 'Hello' }); return () => useUi.setState({ todayDraft: '' }) }],
  ['an answer on its way', () => { useUi.setState({ runs: { c_1: { runId: null, sends: 1, sent: [], asked: null } as never } }); return () => useUi.setState({ runs: {} }) }],
  ['a held file', () => { const k = keepFile(new File(['1'], 'a.csv')); return () => dropFile(k) }],
  ['a write on its way', holdReload],
  ['a toast with Undo', () => { const id = useUi.getState().showToast('Deleted 2 tasks', { undo: () => undefined }); return () => useUi.getState().dismissToast(id) }],
  ['an open dialog', () => { const d = document.body.appendChild(document.createElement('div')); d.setAttribute('role', 'dialog'); return () => d.remove() }],
  ['a field being filled in', () => { const f = document.body.appendChild(document.createElement('input')); f.value = 'x'; f.focus(); return () => f.remove() }],
])('%s holds the reload until it is gone', (_, hold) => {
  const release = hold()
  noteRelease('b2')
  wait()
  expect(reload).not.toHaveBeenCalled()
  release()
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
})

const add = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.body.appendChild(document.createElement(tag))
const typed = <T extends HTMLElement>(field: T, words: (f: T) => void) => { field.focus(); words(field); field.dispatchEvent(new Event('input', { bubbles: true })) }
const hidden = () => { vi.spyOn(document, 'hidden', 'get').mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')) }

// An approval's change note, a tool's Edit details, the action limits editor: words kept only in the field.
test.each<[string, () => () => void]>([
  ['a note typed and left', () => { const f = add('textarea'); typed(f, x => { x.value = 'Use 20' }); f.blur(); return () => f.remove() }],
  ['a name typed, with an empty field focused after it', () => { const [a, b] = [add('input'), add('input')]; typed(a, x => { x.value = 'Store' }); b.focus(); return () => { a.remove(); b.remove() } }],
  ['an editable block typed in and left', () => { const d = add('div'); d.setAttribute('contenteditable', 'true'); d.tabIndex = 0; typed(d, x => { x.textContent = 'Hi' }); d.blur(); return () => d.remove() }],
  // An HTML file used in the side panel: its frame's events never reach the app.
  ['a frame in use', () => { const f = add('iframe'); f.focus(); return () => f.remove() }],
  ['a frame used and left', () => { const f = add('iframe'); f.focus(); window.dispatchEvent(new Event('blur')); f.blur(); return () => f.remove() }],
])('%s holds the reload of a hidden tab until it is off the page', (_, hold) => {
  const release = hold()
  noteRelease('b2')
  hidden()
  wait()
  expect(reload).not.toHaveBeenCalled()
  release()
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test('a field nobody typed in, filled by the page, holds nothing once left', () => {
  add('input').value = 'Saved name'
  noteRelease('b2')
  hidden()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test('the transport reads the build from an answer, and holds the reload while a write is out', async () => {
  let answer!: (r: Response) => void
  const t = new Transport({ timeoutMs: 10 * IDLE_MS, fetch: () => new Promise(r => { answer = r }) })
  // Loaded first: a cold import would outlast the wait below.
  await t.contract()
  noteRelease('b2')
  wait(1)
  const write = t.call({ method: 'POST', path: '/api/x', schema: 'ack', json: {} })
  await vi.waitFor(() => expect(answer).toBeDefined())
  wait()
  expect(reload).not.toHaveBeenCalled()
  answer(new Response('{}', { headers: { [RELEASE_HEADER]: 'b3' } }))
  await write
  expect(newerRelease()).toBe('b3')
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
})

test('a toast with no Undo holds nothing', () => {
  const id = useUi.getState().showToast('Saved')
  noteRelease('b2')
  hidden()
  expect(reload).toHaveBeenCalledTimes(1)
  useUi.getState().dismissToast(id)
  vi.restoreAllMocks()
})

const routine = (rev: number) => ({
  id: 'rt_a', name: 'Routine', what: 'Check stock.', freq: 'Daily', day: '', time: { hour: 6, minute: 0 }, next: { iso: new Date(0).toISOString(), ms: 0 }, need: 1, canManage: true, rev,
})
/** A server with one deleted routine, which a restore or a delete moves. */
function routes(): Routes {
  let deleted = true
  let rev = 1
  const move = (to: boolean) => () => { deleted = to; return { body: { routine: routine(++rev), enabled: true } } }
  return {
    ...reads(),
    'GET /api/routines': () => ({ body: { routines: deleted ? [] : [routine(rev)], deleted: deleted ? [routine(rev)] : [], enabled: { rt_a: true } } }),
    'POST /api/routines/rt_a/restore': move(false),
    'POST /api/routines/rt_a/delete': move(true),
  }
}
/** The real client over a fake server whose answers to `path` can be held back. */
function client(path: string) {
  const s = server(routes())
  let gate: Promise<void> | undefined
  let open = () => {}
  const agent = new HttpAgent({
    timeoutMs: 10 * IDLE_MS,
    fetch: async (input, init) => { const answer = await s.fetch(input, init); if (new URL(String(input), 'http://x.test').pathname === path) await gate; return answer },
  })
  const sent = () => s.calls.map(c => `${c.method} ${c.path}`)
  return { agent, sent, hold: () => { gate = new Promise(r => { open = r }) }, release: () => { open() } }
}

test('a hidden tab waits for the read after a write, and for the write queued behind it', async () => {
  const { agent, sent, hold, release } = client('/api/routines')
  await agent.whenLoaded()
  const listReads = () => sent().filter(c => c === 'GET /api/routines').length
  const before = listReads()
  hold()
  noteRelease('b2')
  const undo = agent.restoreRoutine('rt_a')
  const again = agent.deleteRoutine('rt_a')
  // The restore is saved; only its read of the list is out.
  await vi.waitFor(() => expect(listReads()).toBe(before + 1))
  hidden()
  expect(sent()).not.toContain('POST /api/routines/rt_a/delete')
  expect(reload).not.toHaveBeenCalled()
  release()
  await Promise.all([undo, again])
  expect(sent()).toContain('POST /api/routines/rt_a/delete')
  wait()
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test('a hidden tab waits for the read after a write with nothing behind it', async () => {
  const { agent, sent, hold, release } = client('/api/routines')
  await agent.whenLoaded()
  const before = sent().length
  hold()
  noteRelease('b2')
  const undo = agent.restoreRoutine('rt_a')
  await vi.waitFor(() => expect(sent().slice(before)).toContain('GET /api/routines'))
  hidden()
  expect(reload).not.toHaveBeenCalled()
  release()
  await undo
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test('a refused write lets the reload go', async () => {
  const agent = new HttpAgent({ fetch: server({ ...routes(), 'POST /api/routines/rt_a/restore': { status: 503 } }).fetch })
  await agent.whenLoaded()
  noteRelease('b2')
  await expect(agent.restoreRoutine('rt_a')).rejects.toThrow()
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
})

test.each<[string, (o: { fetch: typeof fetch; loadContract: () => Promise<typeof import('./agent/http/schemas')> }) => Promise<unknown>]>([
  ['the client', o => new HttpAgent(o).setSetting('g:name', 'Sam Mercer')],
  ['the transport', o => new Transport(o).call({ method: 'PUT', path: '/api/settings/personal/g:name', schema: 'setting', json: {} })],
])('a write asked of %s before the schemas are here holds a hidden tab until it is saved', async (_, write) => {
  const schemas = await import('./agent/http/schemas')
  const { fetch, calls } = server({ ...routes(), 'PUT /api/settings/personal/g:name': { body: record('g:name', 'Sam Mercer', 1) } })
  let arrive!: () => void
  const here = new Promise<void>(r => { arrive = r })
  const saved = write({ fetch, loadContract: () => here.then(() => schemas) })
  noteRelease('b2')
  hidden()
  expect(reload).not.toHaveBeenCalled()
  arrive()
  await saved
  expect(calls.map(c => c.method)).toContain('PUT')
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})

test('a write whose own code is still loading holds a hidden tab until it is sent', async () => {
  const rule = { kind: 'late-orders' as const, words: 'preorders', skus: [] }
  const saved = { id: `cr_${'A'.repeat(22)}`, ...rule, by: 'm_Sam', at: { iso: new Date(0).toISOString(), ms: 0 } }
  const { fetch, calls } = server({ ...routes(), 'POST /api/today/rules': { body: { rule: saved, added: true } } })
  const agent = new HttpAgent({ fetch })
  await agent.whenLoaded()
  noteRelease('b2')
  const add = agent.checkRules.add(rule)
  hidden()
  expect(reload).not.toHaveBeenCalled()
  await add
  expect(calls.map(c => `${c.method} ${c.path}`)).toContain('POST /api/today/rules')
  wait()
  expect(reload).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
})
