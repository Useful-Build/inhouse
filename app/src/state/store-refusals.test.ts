// @vitest-environment jsdom
// A change the server refuses must not be reported as done. Ways it could break: the toast shows before the answer, or a
// delete sent in several groups counts (and offers to undo) the tasks of a group that was refused.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { agent } from '../agent'
import { useUi } from './store'
import { undoAside } from './today-visit'

const refuse = () => Promise.reject(new Error('refused'))
const texts = () => useUi.getState().toasts.map(t => t.text)
const answered = () => new Promise(resolve => setTimeout(resolve))
const ids = Array.from({ length: 51 }, (_, i) => `c${i}`)

beforeEach(() => { useUi.setState({ toasts: [] }); vi.spyOn(console, 'warn').mockImplementation(() => undefined) })
afterEach(() => { vi.restoreAllMocks() })

describe('a refused change says nothing worked', () => {
  test('deleting tasks', async () => {
    vi.spyOn(agent, 'deleteChats').mockImplementation(refuse)
    useUi.getState().deleteChats(['c1'])
    await answered()
    expect(texts()).toEqual([])
  })

  test.each(['snoozed', 'dismissed', 'declined', 'done'] as const)('setting a card aside (%s)', async reason => {
    vi.spyOn(agent, 'setAside').mockImplementation(refuse)
    useUi.getState().setAside('oversell', reason)
    await answered()
    expect(texts()).toEqual([])
  })

  test.each([true, false])('pinning a task (%s)', async pinned => {
    vi.spyOn(agent, 'pinChat').mockImplementation(refuse)
    useUi.getState().pinChat('c1', pinned)
    await answered()
    expect(texts()).toEqual([])
  })
})

test('a card brought back before the answer gets no stale message', async () => {
  let answer!: () => void
  vi.spyOn(agent, 'setAside').mockImplementationOnce(() => new Promise<void>(resolve => { answer = resolve })).mockResolvedValue()
  useUi.getState().setAside('oversell', 'snoozed')
  undoAside('oversell')
  answer()
  await answered()
  expect(texts()).toEqual([])
})

test('a delete with one group refused counts and undoes only the tasks that were deleted', async () => {
  vi.spyOn(agent, 'deleteChats').mockImplementation(some => (some.length === 1 ? refuse() : Promise.resolve()))
  const restore = vi.spyOn(agent, 'restoreChats').mockResolvedValue()
  useUi.getState().deleteChats(ids)
  await answered()
  expect(texts()).toEqual(['Deleted 50 tasks'])
  useUi.getState().toasts[0]!.undo!()
  expect(restore.mock.calls.flatMap(c => c[0])).toEqual(ids.slice(0, 50))
})

test('a second delete joins the toast still up, and one refused adds nothing to it', async () => {
  const del = vi.spyOn(agent, 'deleteChats').mockResolvedValue()
  useUi.getState().deleteChats(['c1'])
  await answered()
  useUi.getState().deleteChats(['c2'])
  await answered()
  expect(texts()).toEqual(['Deleted 2 tasks'])
  del.mockImplementation(refuse)
  useUi.getState().deleteChats(['c3'])
  await answered()
  expect(texts()).toEqual(['Deleted 2 tasks'])
})
