// What a Today card says about its fix. Ways it could mislead, written first:
//  1. it promises something the server didn't say: words of its own beside a card with no `can` and no fix, or "fixed";
//  2. it links to a teammate's private task, or offers their fix's answer to someone who can't give it;
//  3. a missing step offers a button to someone who can't take it, or a stopped fix offers a start its step still blocks;
//  4. a running fix can be started again, or a stopped one can't, by its starter or by a teammate;
//  5. it says who a fix waits on when an older server didn't;
//  6. an agent that answered with nothing to change reads as a failure to try again, or as a problem fixed.
import { describe, expect, test } from 'vitest'
import type { TodayCan, TodayFix } from '../../../shared/contract/today'
import { lookOf, stepLabel } from './fix-look'

const NEXT = 'Stop overselling and tag the 5 orders.'
const at = { iso: '2026-12-15T12:00:00.000Z', ms: Date.parse('2026-12-15T12:00:00.000Z') }
const TASK = 'c_AAAAAAAAAAAAAAAAAAAAAA'
const fix = (o: Partial<TodayFix> = {}): TodayFix => ({ state: 'working', by: 'm_me', startedAt: at, taskId: TASK, ...o })
const theirs = (o: Partial<TodayFix> = {}) => fix({ by: 'm_priya', taskId: null, ...o })
const AGENT: TodayCan = { mode: 'agent', label: 'Stop overselling' }
const needs = (by: 'you' | 'admin'): TodayCan => ({ mode: 'needs_setup', label: 'Answer it', step: { key: 'connect', tool: 'gorgias', by, text: 'Connect Gorgias first.' } })
const look = (o: { fix?: TodayFix; can?: TodayCan; admin?: boolean } = {}) => lookOf({ fix: o.fix, can: o.can, next: NEXT, meId: 'm_me', name: o.fix?.by === 'm_me' ? 'Sam' : 'Priya', admin: o.admin ?? false })

describe('a card with no fix', () => {
  test('a card left out of `can` says nothing new (failure 1)', () => { expect(look()).toBeNull() })
  test('the button has the server\'s label; a guide says the agent prepares it and walks them through', () => {
    expect(look({ can: AGENT })).toMatchObject({ text: NEXT, main: { kind: 'start', label: 'Stop overselling' }, putOff: true, open: null })
    expect(look({ can: { mode: 'guide', label: 'Prepare the reply' } })).toMatchObject({ text: "Stop overselling and tag the 5 orders. I'll prepare it and walk you through it.", main: { kind: 'start', label: 'Prepare the reply' } })
  })
  test('what the server says of a next step already done, or not possible yet, stands in its place', () => {
    const can: TodayCan = { mode: 'agent', label: 'Handle what’s left', text: 'Overselling was already stopped on A-1.' }
    expect(look({ can })).toMatchObject({ text: 'Overselling was already stopped on A-1.', main: { kind: 'start', label: 'Handle what’s left' } })
  })
  test('a missing step is said to everyone, and is a button only for whoever can take it (failure 3)', () => {
    expect(look({ can: needs('you') })).toMatchObject({ text: 'Connect Gorgias first.', main: { kind: 'step' } })
    expect(look({ can: needs('admin') })).toMatchObject({ text: 'Connect Gorgias first.', main: null })
  })
  test('each step\'s button says where it goes', () => {
    const step = (key: string) => stepLabel({ key, tool: 'gorgias', by: 'you', text: '' } as Parameters<typeof stepLabel>[0], 'Gorgias')
    expect(['connect', 'reconnect', 'allow', 'tools'].map(step)).toEqual(['Connect Gorgias', 'Reconnect Gorgias', 'Open settings', 'Open Gorgias'])
  })
})

describe('a card with a fix', () => {
  test('working: never a second start, mine opens its task, a teammate\'s has no link (failures 2 and 4)', () => {
    expect(look({ fix: fix(), can: AGENT })).toMatchObject({ main: null, open: TASK, putOff: false })
    expect(look({ fix: theirs(), can: AGENT })).toMatchObject({ text: 'Priya is on it.', main: null, open: null, putOff: false })
  })
  test('waiting on its starter: they review it; a teammate only reads that it waits on them', () => {
    expect(look({ fix: fix({ state: 'waiting', waitingFor: 'starter' }) })).toMatchObject({ text: "It's waiting for your answer.", main: { kind: 'open', taskId: TASK }, open: null })
    expect(look({ fix: theirs({ state: 'waiting', waitingFor: 'starter' }), admin: true })).toMatchObject({ text: "Priya is on it. It's waiting for their answer.", main: null })
  })
  test('waiting on an admin: an admin is sent to Approvals, a member isn\'t (failure 2)', () => {
    const waits = theirs({ state: 'waiting', waitingFor: 'admin' })
    expect(look({ fix: waits, admin: true })).toMatchObject({ text: "Priya is on it. It's waiting for an admin's answer.", main: { kind: 'approvals' } })
    expect(look({ fix: waits })?.main).toBeNull()
    expect(look({ fix: fix({ state: 'waiting', waitingFor: 'admin' }) })).toMatchObject({ main: null, open: TASK })
  })
  test('an older server says no one, so neither does the card (failure 5)', () => {
    expect(look({ fix: fix({ state: 'waiting' }) })).toMatchObject({ text: "It's waiting for an answer.", main: null, open: TASK })
  })
  test('stopped: anyone starts it again, unless a step is still missing (failures 3 and 4)', () => {
    expect(look({ fix: fix({ state: 'stopped' }), can: AGENT })).toMatchObject({ main: { kind: 'start', label: 'Try again' }, open: TASK, putOff: true })
    expect(look({ fix: theirs({ state: 'stopped' }) })).toMatchObject({ main: { kind: 'start', label: 'Try again' }, open: null, putOff: true })
    expect(look({ fix: theirs({ state: 'stopped' }), can: needs('admin') })).toMatchObject({ text: 'Priya started this. It stopped without proposing a change. Connect Gorgias first.', main: null })
  })
  test('answered: calm, with the task for its starter and the person\'s own answers, never "stopped" or a start (failure 6)', () => {
    expect(look({ fix: fix({ state: 'answered' }), can: AGENT })).toEqual({ mark: 'check_circle', text: 'Your Inhouse agent answered in its task. Nothing was changed.', main: null, open: TASK, putOff: true })
    expect(look({ fix: theirs({ state: 'answered' }), can: needs('you'), admin: true })).toEqual({ mark: 'check_circle', text: 'Priya started this. Your Inhouse agent answered in their task. Nothing was changed.', main: null, open: null, putOff: true })
  })
  test('the count is the server\'s own line, and no state ever says "fixed" by itself (failure 1)', () => {
    const line = '2 of 3 done. 1 was declined.'
    expect(look({ fix: fix({ state: 'stopped', result: { verdict: 'partly', line } }) })?.text).toBe(line)
    for (const state of ['working', 'waiting', 'answered', 'stopped'] as const) for (const f of [fix({ state }), theirs({ state })]) expect(look({ fix: f, can: AGENT })?.text).not.toMatch(/fixed|solved|resolved/i)
  })
})
