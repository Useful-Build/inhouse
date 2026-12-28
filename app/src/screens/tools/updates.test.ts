// @vitest-environment node
// Check for updates. Ways it could break: every tool is asked at once, a slow tool holds the others' results back, a
// second press starts a second check, a tool that was removed, paused or signed out meanwhile still shows a result, one
// that can't be read is asked anyway or isn't named, or a line claims more than the counts say.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionCheckChanges, ConnectionCheckResult } from '../../../shared/contract/connections'
import { AgentError } from '../../agent/types'
import type { State } from './page/states'

interface Row { name: string; paused?: boolean; connection?: { id: string; state: State; built?: true } }
const world = { details: {} as Record<string, Row>, unreadable: false, listeners: new Set<() => void>(), retry: vi.fn(async () => {}), answers: new Map<string, { give: (r: ConnectionCheckResult) => void; refuse: (e: unknown) => void }>() }
const changed = () => world.listeners.forEach(l => l())
vi.mock('../../agent', () => ({
  agent: {
    subscribe: (l: () => void) => { world.listeners.add(l); return () => { world.listeners.delete(l) } },
    read: () => ({ tools: { details: world.details, connectionsUnreadable: world.unreadable }, resources: { tools: { status: 'ready' } } }),
    retry: () => world.retry(),
    connections: { check: (id: string) => new Promise<ConnectionCheckResult>((give, refuse) => { world.answers.set(id, { give, refuse }) }) },
  },
}))
vi.mock('../../state/display', () => ({ nowOf: () => 1_000, display: () => ({ timeZone: 'UTC', locale: 'en-US' }) }))
const { AT_ONCE, checkAgain, checkForUpdates, checkable, closeUpdates, isChecking, updatesNow } = await import('./updates')
const { lineOf, summaryOf } = await import('./update-words')

const counts = (over: Partial<ConnectionCheckChanges> = {}): ConnectionCheckChanges => ({ added: 0, addedAsk: 0, updated: 0, updatedAsk: 0, removed: 0, ...over })
const row = (name: string, state: State = 'live', over: Partial<Row> = {}): Row => ({ name, connection: { id: name, state }, ...over })
const flush = () => new Promise(resolve => setTimeout(resolve))
const give = async (id: string, changes?: ConnectionCheckChanges) => { world.answers.get(id)!.give({ listed: 1, ...(changes ? { changes } : {}) }); await flush() }
const refuse = async (id: string, e: unknown) => { world.answers.get(id)!.refuse(e); await flush() }
const asked = () => [...world.answers.keys()]
const summary = () => summaryOf(updatesNow()!, 'just now')

beforeEach(() => {
  closeUpdates()
  world.answers.clear(); world.listeners.clear(); world.unreadable = false
  world.retry.mockReset().mockResolvedValue(undefined)
  world.details = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F'].map(n => [n, row(n)]))
})

test('it asks each connected tool that its own page would check, and names the ones it has no access to', () => {
  world.details = {
    shopify: { name: 'Shopify' }, live: row('Live'), built: row('Built', 'live', { connection: { id: 'built', state: 'live', built: true } }), paused: row('Paused', 'live', { paused: true }),
    out: row('Signed out', 'sign_in_again'), started: row('Started', 'waiting_signin'),
  }
  expect(checkable(world.details as never)).toEqual({ ids: ['live'], skipped: ['Paused', 'Signed out'] })
})

test('four at a time: a slow one holds nothing back, each settles as it answers, and a second press does nothing', async () => {
  void checkForUpdates(); void checkForUpdates()
  await flush()
  expect(AT_ONCE).toBe(4)
  expect(asked()).toEqual(['A', 'B', 'C', 'D'])
  expect(summary().title).toBe('Checking 1 of 6 connectors')
  // A never hurries: the others go round it.
  await give('B', counts({ added: 1 }))
  expect(asked()).toEqual(['A', 'B', 'C', 'D', 'E'])
  expect(updatesNow()!.outcomes).toEqual({ B: { kind: 'checked', changes: counts({ added: 1 }) } })
  await refuse('C', new AgentError('unavailable', 'no', { reason: 'unreachable' }))
  await give('D', counts()); await give('E', counts()); await give('F', counts())
  expect(updatesNow()!.finishedAt).toBeNull()
  expect(summary().title).toBe('Checking 6 of 6 connectors')
  await give('A', counts())
  expect(updatesNow()!.finishedAt).not.toBeNull()
  // Only what answered is counted as checked.
  expect(summary()).toEqual({ title: 'Checked 5 connectors just now', text: "4 have no changes. 1 couldn't be checked." })
  // Try again asks only the one that didn't answer.
  world.answers.clear()
  const again = checkAgain('C')
  expect(asked()).toEqual(['C'])
  // The button is busy meanwhile, as a second check couldn't start.
  expect(isChecking(updatesNow())).toBe(true)
  await give('C', counts())
  expect(await again).toEqual({ kind: 'checked', changes: counts() })
  expect(isChecking(updatesNow())).toBe(false)
  expect(summary().text).toBe('5 have no changes.')
})

test('a tool removed, paused or signed out before its answer has no result, even if it comes back', async () => {
  world.details = { gone: row('Gone'), rest: row('Rest'), out: row('Quillbay'), ok: row('Ok') }
  void checkForUpdates(); await flush()
  const { gone, ...left } = world.details
  world.details = { ...left, rest: row('Rest', 'live', { paused: true }) }; changed()
  world.details = { ...world.details, gone: gone! }; changed()
  await give('gone', counts({ added: 2 })); await give('rest', counts({ added: 2 }))
  // The refusal is the sign-in ending: the list read after it says so before the answer shows.
  world.retry.mockImplementation(async () => { world.details = { ...world.details, out: row('Quillbay', 'sign_in_again') }; changed() })
  await refuse('out', new AgentError('unavailable', 'no'))
  await give('ok', counts())
  expect(updatesNow()).toMatchObject({ ids: ['ok'], moved: ['Quillbay'], outcomes: { ok: { kind: 'checked' } } })
  expect(Object.keys(updatesNow()!.outcomes)).toEqual(['ok'])
  expect(summary()).toEqual({ title: 'Checked 2 connectors just now', text: '1 has no changes. Quillbay moved to Needs you.' })
})

test('a tool that answered with nothing left in use moved to Needs you: it is named, and the results stay open', async () => {
  world.details = { a: row('Quillbay') }
  void checkForUpdates(); await flush()
  world.details = { a: row('Quillbay', 'needs_review') }; changed()
  await give('a')
  expect(summary()).toEqual({ title: 'Checked 1 connector just now', text: 'Quillbay moved to Needs you.' })
})

test("a list that couldn't be read takes nothing away; the last tool removed closes the results", async () => {
  world.details = { a: row('A') }
  void checkForUpdates(); await flush()
  const held = world.details
  world.details = {}; world.unreadable = true; changed()
  expect(updatesNow()!.ids).toEqual(['a'])
  world.details = held; world.unreadable = false; changed()
  await give('a', counts({ removed: 1 }))
  expect(updatesNow()!.finishedAt).not.toBeNull()
  world.details = {}; changed()
  expect(updatesNow()).toBeNull()
  expect(world.listeners.size).toBe(0)
})

describe('the words', () => {
  test.each([
    [counts({ added: 1 }), '1 new read. Inhouse can use it now.', 'View', '1 new'],
    [counts({ added: 2, addedAsk: 2 }), '2 new actions. Both ask first until you choose.', 'Review', '2 new'],
    [counts({ added: 3, addedAsk: 1 }), '3 new actions. 1 asks first until you choose.', 'Review', '3 new'],
    [counts({ updated: 1 }), '1 updated action. It keeps the permission you gave it.', 'View', '1 updated'],
    [counts({ updated: 2, updatedAsk: 2 }), '2 updated actions. They ask first now.', 'Review', '2 updated'],
    [counts({ removed: 2 }), "2 removed actions. Inhouse can't use them now.", 'View', '2 removed'],
    [counts({ added: 1, addedAsk: 1, removed: 1 }), "1 new action. It asks first until you choose. 1 removed action. Inhouse can't use it now.", 'Review', '1 new'],
  ])('%o', (changes, text, action, short) => {
    expect(lineOf({ kind: 'checked', changes })).toEqual({ text, warn: false, action, short })
  })
  test('no change and no counts say nothing on their own; a silent tool and any other failure offer Try again', () => {
    expect([lineOf({ kind: 'checked', changes: counts() }), lineOf({ kind: 'checked' })]).toEqual([null, null])
    expect(lineOf({ kind: 'failed', silent: true })).toMatchObject({ text: "Didn't answer. Inhouse tries again when it needs it.", action: 'Try again' })
    expect(lineOf({ kind: 'failed', silent: false })).toMatchObject({ text: "We couldn't check it.", action: 'Try again' })
  })
  test('the summary: nothing changed, who was skipped and why, and only that it was checked when a hub sends no counts', () => {
    const run = { ids: ['a'], skipped: [], moved: [], outcomes: { a: { kind: 'checked' as const, changes: counts() } }, busy: new Set<string>(), finishedAt: { iso: '', ms: 1 } }
    expect(summaryOf(run, 'just now')).toEqual({ title: 'Checked 1 connector just now', text: 'Nothing changed.' })
    expect(summaryOf({ ...run, outcomes: { a: { kind: 'checked' } } }, 'just now').text).toBe('')
    const failed = { kind: 'failed' as const, silent: true }
    expect(summaryOf({ ...run, ids: ['a', 'b'], outcomes: { a: failed, b: failed } }, 'just now')).toEqual({ title: "Couldn't check 2 connectors just now", text: '' })
    expect(summaryOf({ ...run, skipped: ['Quillbay'] }, 'just now').text).toBe('Nothing changed. Quillbay was skipped because Inhouse has no access right now.')
    expect(summaryOf({ ...run, skipped: ['Quillbay', 'Tide'] }, 'just now').text).toContain('Quillbay and Tide were skipped')
  })
})
