// What a reopened chat shows: stored history by position, then this tab's own messages. Ways it could fail, written first:
//  - a message the history and the live stream both carry shows twice, or at the live place instead of the stored one;
//  - the stored order is changed (a reload must keep it, even where the live stream showed another order);
//  - a message only this tab has (the history hasn't flushed it yet) is dropped;
//  - a failed or never-run turn's stored end row shows nothing after a reload (the silence Q2 saw), shows other words
//    than the live stream did, or shows twice beside the live message.
// The expected lists are written out here, not produced by `mergeHistory`.
import { describe, expect, test } from 'vitest'
import type { ChatMessage } from '../../agent/types'
import type { StoredMessage } from '../../../shared/contract/chats'
import type { ChatEvent } from '../../../shared/contract/runs'
import { chatSource, mergeHistory } from './notes'
import { historyMessages } from './turn-text'
import { emptyView, reduce } from './view'

const T1 = 't_AAAAAAAAAAAAAAAAAAAAAA'
const T2 = 't_BBBBBBBBBBBBBBBBBBBBBB'
const user = (turn: string, text: string): ChatMessage => ({ id: `${turn}.u`, role: 'user', text })
const part = (turn: string, n: number, text: string): ChatMessage => ({ id: `${turn}.${n}`, role: 'agent', trace: '', part: { type: 'text', text } })
const ids = (l: ChatMessage[]) => l.map(m => m.id)

describe('mergeHistory', () => {
  test('stored messages come first in their stored order, then what only this tab has', () => {
    const stored = [user(T1, 'a'), part(T1, 0, 'b'), user(T2, 'c')]
    const live = [part(T2, 0, 'd')]
    expect(ids(mergeHistory(stored, [], live))).toEqual([`${T1}.u`, `${T1}.0`, `${T2}.u`, `${T2}.0`])
  })

  test('a message both carry shows once, at its stored place, even when the live stream showed another order', () => {
    const stored = [user(T1, 'a'), part(T1, 0, 'b'), part(T1, 1, 'c')]
    // The live stream showed the second part first (a reconnect delivered it early), then the question.
    const live = [part(T1, 1, 'c'), user(T1, 'a')]
    expect(ids(mergeHistory(stored, [], live))).toEqual([`${T1}.u`, `${T1}.0`, `${T1}.1`])
  })

  test('with no history the live messages show as they are, and the sample turns of a demo chat come before them', () => {
    expect(ids(mergeHistory(undefined, [], [user(T1, 'a')]))).toEqual([`${T1}.u`])
    expect(ids(mergeHistory([], [user(T1, 'a')], [part(T2, 0, 'z')]))).toEqual([`${T1}.u`, `${T2}.0`])
  })

  test('live rows older than the stored page keep their place before it, and only newer ones follow it', () => {
    const rows = Array.from({ length: 61 }, (_, i) => part(T1, i + 1, `${i + 1}`))
    expect(ids(mergeHistory(rows.slice(10, 60), [], rows))).toEqual(ids(rows))
  })

  test('a line only this tab has stays where it happened, however far the stored thread reaches before and after it', () => {
    const stored = [user(T1, 'a'), part(T1, 0, 'b'), user(T2, 'c'), part(T2, 0, 'd')]
    const failed: ChatMessage = { id: 'local-k1.f', role: 'agent', trace: '', part: { type: 'error', text: 'x', retryQuestion: 'y' } }
    expect(ids(mergeHistory(stored, [], [part(T1, 0, 'b'), failed, user(T2, 'c')]))).toEqual([`${T1}.u`, `${T1}.0`, 'local-k1.f', `${T2}.u`, `${T2}.0`])
  })

  test('nothing is changed in the lists it was given', () => {
    const stored = [user(T1, 'a')]
    const live = [part(T1, 0, 'b')]
    mergeHistory(stored, [], live)
    expect(stored).toHaveLength(1)
    expect(live).toHaveLength(1)
  })
})

describe('chatSource', () => {
  const chats = [{ id: 'kept', turns: [] }, { id: 'sample', turns: [{}] }]
  const list = (status: 'loading' | 'ready' | 'error' | null, held = chats) => ({ chats: held, status })
  test('a chat the list holds with no sample turns is stored, and read; one with sample turns is fresh, and not', () => {
    for (const status of ['loading', 'ready', 'error', null] as const) {
      expect(chatSource('kept', list(status))).toBe('stored')
      expect(chatSource('sample', list(status))).toBe('fresh')
    }
  })
  test('a new chat is fresh: the only one that shows the new-task screen with nothing in it', () => {
    expect(chatSource(null, list('loading'))).toBe('fresh')
    expect(chatSource(null, list(null))).toBe('fresh')
  })
  test('a chat the address names while the list is still loading is stored until the server says otherwise, never fresh', () => {
    expect(chatSource('kept', list('loading', []))).toBe('stored-pending')
  })
  test('a chat the list lacks once it is in (older than its first page, or gone) is read too; with the list failed as well', () => {
    expect(chatSource('older', list('ready'))).toBe('stored-pending')
    expect(chatSource('older', list('error'))).toBe('stored-pending')
  })
  test('the demo has no server list: an unlisted chat is unknown there and reads nothing (its read would be a second notice)', () => {
    expect(chatSource('no-such-chat', list(null))).toBe('fresh')
  })
})

describe('historyMessages: a stored end row in the live words', () => {
  const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }
  const R = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const at = (turn: string, pos: number) => ({ turnId: turn, runId: R, pos, at: AT })
  const storedUser = (turn: string, pos: number, text: string): StoredMessage => ({ id: `${turn}.u`, role: 'user', text, ...at(turn, pos) })
  const end = (turn: string, kind: 'f' | 'x', pos: number, e: Extract<StoredMessage, { role: 'event' }>['end']): StoredMessage =>
    ({ id: `${turn}.${kind}`, role: 'event', text: '', end: e, ...at(turn, pos) })
  const live = (...events: ChatEvent[]) => events.reduce((v, e) => reduce(v, e, AT, R), emptyView()).messages
  const queued = (turn: string, text: string): ChatEvent => ({ type: 'turn.queued', turnId: turn, messageId: `${turn}.u`, text, attachments: [], priority: 'next', by: 'm_sam' })

  test('a failed turn reads as the live failure: same id, words and question to ask again, shown once', () => {
    const page = [storedUser(T1, 0, 'How many?'), end(T1, 'f', 1, { failure: 'protocol', retryQuestion: 'How many?' })]
    const shown = historyMessages(page)
    expect(shown[1]).toEqual({
      id: `${T1}.f`, role: 'agent', trace: T1, at: AT,
      part: { type: 'error', text: "Your Inhouse agent couldn't finish this answer. Nothing was changed.", retryQuestion: 'How many?' },
    })
    const liveMessages = live(queued(T1, 'How many?'), { type: 'turn.finished', turnId: T1, outcome: 'failed', reason: 'protocol' })
    expect(liveMessages.find(m => m.id === `${T1}.f`)).toEqual(shown[1])
    expect(ids(mergeHistory(shown, [], liveMessages))).toEqual([`${T1}.u`, `${T1}.f`])
  })

  test('a cap_reached end reads as the live one, naming the cheaper mode only when the row has one', () => {
    const page = [
      storedUser(T1, 0, 'a'), end(T1, 'f', 1, { failure: 'cap_reached', retryQuestion: 'a', cheaper: 'Instant' }),
      storedUser(T2, 2, 'b'), end(T2, 'f', 3, { failure: 'cap_reached', retryQuestion: 'b' }),
    ]
    const shown = historyMessages(page)
    const liveMessages = live(
      queued(T1, 'a'), { type: 'turn.finished', turnId: T1, outcome: 'failed', reason: 'cap_reached', cheaper: 'Instant' },
      queued(T2, 'b'), { type: 'turn.finished', turnId: T2, outcome: 'failed', reason: 'cap_reached' },
    )
    expect(liveMessages.filter(m => m.role === 'agent')).toEqual([shown[1], shown[3]])
    const words = shown.flatMap(m => (m.role === 'agent' && m.part.type === 'error' ? [m.part.text] : []))
    expect(words).toEqual([
      "There isn't enough left of this month's spending limit for this model, so this answer stopped. Pick a cheaper model, like Instant, and ask again, or an admin can raise the monthly spending limit in Settings.",
      "There isn't enough left of this month's spending limit, so this answer stopped. An admin can raise the monthly spending limit in Settings.",
    ])
  })

  test('a stopped turn and a question paused during its start read as their live notes, each shown once after a reload', () => {
    const page = [
      storedUser(T1, 0, 'a'), end(T1, 'x', 1, { outcome: 'stopped' }),
      storedUser(T2, 2, 'b'), end(T2, 'x', 3, { why: 'paused' }),
    ]
    const shown = historyMessages(page)
    expect(shown).toEqual([
      page[0], { id: `${T1}.x`, role: 'event', text: 'You stopped your Inhouse agent. Nothing was changed.' },
      page[2], { id: `${T2}.x`, role: 'event', text: 'Your Inhouse agent was paused, so this question was not asked.' },
    ])
    const liveMessages = live(
      queued(T1, 'a'), { type: 'turn.started', turnId: T1, model: 'sonnet' }, { type: 'turn.finished', turnId: T1, outcome: 'stopped' },
      queued(T2, 'b'), { type: 'turn.cancelled', turnId: T2, why: 'paused' },
    )
    expect(liveMessages.filter(m => m.role === 'event')).toEqual([shown[1], shown[3]])
    expect(ids(mergeHistory(shown, [], liveMessages))).toEqual([`${T1}.u`, `${T1}.x`, `${T2}.u`, `${T2}.x`])
  })

  test('a question that never ran reads as its live note; one with nothing to say is left out; other messages stay as they are', () => {
    const page = [
      storedUser(T1, 0, 'a'), end(T1, 'x', 1, { why: 'pool_full' }),
      storedUser(T2, 2, 'b'), end(T2, 'x', 3, { why: 'removed' }),
    ]
    expect(historyMessages(page)).toEqual([
      page[0], { id: `${T1}.x`, role: 'event', text: 'Your Inhouse agent is busy right now. Try again in a moment.' }, page[2],
    ])
    const liveMessages = live(queued(T1, 'a'), { type: 'turn.cancelled', turnId: T1, why: 'pool_full' })
    expect(liveMessages.find(m => m.id === `${T1}.x`)).toEqual(historyMessages(page)[1])
  })

  test('a live answer that had streamed part of itself before the pause reads "this answer stopped", live and after a reload, shown once', () => {
    const part: ChatEvent = { type: 'part', turnId: T1, messageId: `${T1}.0`, part: { type: 'text', text: 'Waiting a while.' }, model: 'sonnet', at: AT }
    const agentRow: StoredMessage = { id: `${T1}.0`, role: 'agent', part: { type: 'text', text: 'Waiting a while.' }, trace: T1, ...at(T1, 1) }
    const page = [storedUser(T1, 0, 'a'), agentRow, end(T1, 'x', 2, { why: 'paused' })]
    const shown = historyMessages(page)
    expect(shown[2]).toEqual({ id: `${T1}.x`, role: 'event', text: 'Your Inhouse agent was paused, so this answer stopped.' })
    const liveMessages = live(queued(T1, 'a'), { type: 'turn.started', turnId: T1, model: 'sonnet' }, part, { type: 'turn.cancelled', turnId: T1, why: 'paused' })
    expect(liveMessages.find(m => m.id === `${T1}.x`)).toEqual(shown[2])
    expect(ids(mergeHistory(shown, [], liveMessages))).toEqual([`${T1}.u`, `${T1}.0`, `${T1}.x`])
  })

  test('a live answer stopped by a pause shows the paused note, and a reload shows the same one once', () => {
    const page = [storedUser(T1, 0, 'a'), end(T1, 'x', 1, { why: 'paused' })]
    const shown = historyMessages(page)
    expect(shown[1]).toEqual({ id: `${T1}.x`, role: 'event', text: 'Your Inhouse agent was paused, so this question was not asked.' })
    const liveMessages = live(queued(T1, 'a'), { type: 'turn.started', turnId: T1, model: 'sonnet' }, { type: 'turn.cancelled', turnId: T1, why: 'paused' })
    expect(liveMessages.find(m => m.id === `${T1}.x`)).toEqual(shown[1])
    expect(ids(mergeHistory(shown, [], liveMessages))).toEqual([`${T1}.u`, `${T1}.x`])
  })
})


describe('historyMessages: a stored file note in the live words', () => {
  const AT = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10, 0, 0) }
  const R = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const at = (pos: number) => ({ turnId: T1, runId: R, pos, at: AT })
  const live = (...events: ChatEvent[]) => events.reduce((v, e) => reduce(v, e, AT, R), emptyView()).messages

  test('a file not saved and the files left out read as their live notes, same ids and words, each shown once after a reload', () => {
    const page: StoredMessage[] = [
      { id: `${T1}.u`, role: 'user', text: 'Make the report', ...at(0) },
      { id: `${T1}.l`, role: 'event', text: '', note: { leftOut: ['outputs/big.csv', 'inputs/huge.pdf'] }, ...at(1) },
      { id: `${T1}.r.report.exe`, role: 'event', text: '', note: { refused: { name: 'report.exe', reason: 'type_not_allowed' } }, ...at(2) },
    ]
    const shown = historyMessages(page)
    const liveMessages = live(
      { type: 'turn.queued', turnId: T1, messageId: `${T1}.u`, text: 'Make the report', attachments: [], priority: 'next', by: 'm_sam' },
      { type: 'files.restored', turnId: T1, restored: 1, leftOut: ['outputs/big.csv', 'inputs/huge.pdf'] },
      { type: 'file.refused', turnId: T1, name: 'report.exe', reason: 'type_not_allowed' },
    )
    expect(shown.slice(1)).toEqual(liveMessages.filter(m => m.role === 'event'))
    expect(shown[1]).toMatchObject({ role: 'event', text: expect.stringContaining('big.csv and huge.pdf') })
    expect(shown[2]).toMatchObject({ role: 'event', text: expect.stringContaining('Your Inhouse agent made report.exe') })
    expect(ids(mergeHistory(shown, [], liveMessages))).toEqual([`${T1}.u`, `${T1}.l`, `${T1}.r.report.exe`])
  })
})
