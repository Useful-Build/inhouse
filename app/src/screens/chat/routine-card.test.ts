// What the chat's routine card says, against words written out here. Ways it could mislead, written first:
//  - a switch that disagrees with the Routines page (it must read the list's state, not the card's snapshot);
//  - a card for a routine switched off or deleted that still promises a next run;
//  - a switch offered to someone who may not manage the routine;
//  - "Created" on a routine the agent only changed.
import { describe, expect, test } from 'vitest'
import type { RoutineCard } from '../../agent/types'
import { routineCardView } from './routine-card'

const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const card: RoutineCard = { id: 'rt_a', name: 'Stock check', freq: 'Daily', day: 'Daily', time: { hour: 6, minute: 0 }, next: at(Date.UTC(2030, 0, 1, 6)), note: '', change: 'created' }
const live = { name: 'Stock check (weekdays)', freq: 'Weekdays', day: 'Weekdays', time: { hour: 7, minute: 30 }, next: at(Date.UTC(2030, 0, 2, 7, 30)), canManage: true }
const none = { live: undefined, on: undefined, deleted: false, paused: false }

describe('routineCardView', () => {
  test('says Created or Updated from the card', () => {
    expect(routineCardView(card, none).kicker).toBe('Created routine')
    expect(routineCardView({ ...card, change: 'updated' }, none).kicker).toBe('Updated routine')
    expect(routineCardView({ ...card, change: undefined }, none).kicker).toBe('Created routine')
  })
  test('before the list holds the routine it shows the snapshot and no switch', () => {
    const v = routineCardView(card, none)
    expect(v).toMatchObject({ name: 'Stock check', status: 'on', toggle: null })
    expect(v.line).not.toBeNull()
  })
  test('a routine the agent made reads on with its next run from the first', () => {
    expect(routineCardView(card, none)).toMatchObject({ name: 'Stock check', status: 'on', line: expect.stringMatching(/^Next run /) })
  })
  test('it shows what the routine does: the card\'s instruction, then the list\'s once it holds the routine, or nothing on an older card', () => {
    expect(routineCardView({ ...card, description: 'Counts the socks.' }, none).what).toBe('Counts the socks.')
    expect(routineCardView({ ...card, description: 'Counts the socks.' }, { ...none, live: { ...live, what: 'Counts every sock.' }, on: true }).what).toBe('Counts every sock.')
    expect(routineCardView(card, none).what).toBeNull()
  })
  test("an older card's instruction never shows, before the list holds the routine or once it is deleted", () => {
    const old = { ...card, what: 'Use orders_search with processedFrom.' }
    expect(routineCardView(old, none).what).toBeNull()
    expect(routineCardView(old, { ...none, deleted: true }).what).toBeNull()
    expect(routineCardView(old, { ...none, live: { ...live, what: '' }, on: true }).what).toBe('')
  })
  test('a routine the agent changed while it was off reads Switched off from the first, with no next run', () => {
    expect(routineCardView({ ...card, change: 'updated', enabled: false }, none)).toMatchObject({ name: 'Stock check', status: 'off', line: 'Switched off', toggle: null })
  })
  test('once the list holds it, the list wins: name, schedule and switch', () => {
    const on = routineCardView(card, { ...none, live, on: true })
    expect(on).toMatchObject({ name: 'Stock check (weekdays)', status: 'on', toggle: { on: true, turnsTo: false, allowed: true } })
    expect(on.when).toContain('7:30')
    const off = routineCardView(card, { ...none, live, on: false })
    expect(off).toMatchObject({ status: 'off', line: 'Switched off', toggle: { on: false, turnsTo: true } })
  })
  test('a paused agent says Paused, and a person who cannot manage it gets a switch they cannot flip', () => {
    expect(routineCardView(card, { ...none, live, on: true, paused: true }).line).toBe('Paused')
    expect(routineCardView(card, { ...none, live: { ...live, canManage: false }, on: true }).toggle?.allowed).toBe(false)
  })
  test('a deleted routine has no switch and no next run', () => {
    expect(routineCardView(card, { ...none, live, on: true, deleted: true })).toMatchObject({ status: 'deleted', line: null, toggle: null })
    expect(routineCardView(card, { ...none, deleted: true })).toMatchObject({ name: 'Stock check', status: 'deleted', toggle: null })
  })
})
