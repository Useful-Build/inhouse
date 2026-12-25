// @vitest-environment jsdom
// A routine's and a run's own links. Ways they can fail, written first:
//  - a link that names a run reads as the routine, or a malformed escape throws;
//  - a link from outside (typed, Today's report link) leaves Back with nowhere to go but out of Routines;
//  - Back from a run skips the routine, or Close leaves the routine's entry behind;
//  - an entry point (the bell, Approvals) opens the run with no list or routine under it.
import { beforeEach, describe, expect, test, vi } from 'vitest'

const ui = vi.hoisted(() => ({ page: 'today', go: vi.fn() }))
vi.mock('../state/store', () => ({ useUi: { getState: () => ui } }))
vi.mock('../breadcrumbs', () => ({ noteRoute: () => {} }))

const { routineRouteOf, routineHash, settleRoutineEntry, openRoutine, openRun, closeRoutine, backToRoutine, goRoutine, sheetDepth } = await import('./routine-route')

/** The tab's entries as hash and depth, oldest first, and the one shown (`at`). */
const entries: { hash: string; depth: number | null }[] = []
let at = -1
beforeEach(() => {
  ui.page = 'today'; ui.go.mockReset()
  // A history stand-in: jsdom's moves don't fire hashchange, so this one records the entries the app writes.
  vi.spyOn(history, 'pushState').mockImplementation((state, _t, url) => { entries.splice(at + 1); entries.push({ hash: String(url), depth: sheetDepth(state) }); at++; setHash(String(url), state) })
  vi.spyOn(history, 'replaceState').mockImplementation((state, _t, url) => { entries[at] = { hash: String(url), depth: sheetDepth(state) }; setHash(String(url), state) })
  vi.spyOn(history, 'go').mockImplementation(n => { at += n ?? 0; setHash(entries[at]!.hash, entries[at]!.depth === null ? null : { routineSheet: entries[at]!.depth }); window.dispatchEvent(new HashChangeEvent('hashchange')) })
  start('#/today')
})
let state: unknown = null
function setHash(hash: string, s: unknown) { state = s; window.location.hash = hash.replace(/^#/, '') }
Object.defineProperty(history, 'state', { get: () => state, configurable: true })
function start(hash: string) { entries.length = 0; entries.push({ hash, depth: null }); at = 0; setHash(hash, null) }
const trail = () => entries.slice(0, at + 1).map(e => e.hash)

describe('routineRouteOf', () => {
  test('reads a routine and a run, and nothing else', () => {
    expect(routineRouteOf('#/routines/rt_a')).toEqual({ id: 'rt_a', chatId: null })
    expect(routineRouteOf('#/routines/rt_a/runs/rc_b')).toEqual({ id: 'rt_a', chatId: 'rc_b' })
    expect(routineRouteOf(routineHash('rt a', 'rc/b'))).toEqual({ id: 'rt a', chatId: 'rc/b' })
    expect(routineRouteOf('#/routines/%E0%A4%A')).toEqual({ id: '%E0%A4%A', chatId: null })
    for (const h of ['#/routines', '#/routines/', '#/routines/a/runs', '#/routines/a/other/b', '#/library/a']) expect(routineRouteOf(h)).toBeNull()
  })
})

describe('Back walks run, routine, list', () => {
  test('a link from outside gets the list and the routine laid under it, keeping its address', () => {
    start('#/routines/rt_a/runs/rc_b')
    settleRoutineEntry()
    expect(trail()).toEqual(['#/routines', '#/routines/rt_a', '#/routines/rt_a/runs/rc_b'])
    expect(location.hash).toBe('#/routines/rt_a/runs/rc_b')
    // Once laid, the entry is the app's: settling again changes nothing.
    settleRoutineEntry()
    expect(trail()).toHaveLength(3)
  })

  test('from the list: a routine, then a run; Back to the routine, then Close to the list', () => {
    start('#/routines')
    openRoutine('rt_a')
    openRun('rt_a', 'rc_b')
    expect(trail()).toEqual(['#/routines', '#/routines/rt_a', '#/routines/rt_a/runs/rc_b'])
    backToRoutine('rt_a')
    expect(location.hash).toBe('#/routines/rt_a')
    closeRoutine()
    expect(location.hash).toBe('#/routines')
  })

  test('Close from a run steps back over both entries, and runs what follows once the list is back', () => {
    start('#/routines')
    openRoutine('rt_a')
    openRun('rt_a', 'rc_b')
    const then = vi.fn()
    closeRoutine(then)
    expect(location.hash).toBe('#/routines')
    expect(then).toHaveBeenCalledOnce()
  })

  test('the bell, Approvals or Activity open the run with the list and routine under it, from another page', () => {
    goRoutine('rt_a', 'rc_b')
    expect(trail()).toEqual(['#/today', '#/routines', '#/routines/rt_a', '#/routines/rt_a/runs/rc_b'])
    expect(ui.go).toHaveBeenCalledWith('routines')
  })

  test('openRoutine from another page lays the list under the routine so Close returns to the list', () => {
    start('#/chats/c1')
    openRoutine('rt_a')
    expect(trail()).toEqual(['#/chats/c1', '#/routines', '#/routines/rt_a'])
    const then = vi.fn()
    closeRoutine(then)
    expect(location.hash).toBe('#/routines')
    expect(then).toHaveBeenCalledOnce()
  })
})
