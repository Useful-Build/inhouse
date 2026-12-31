// @vitest-environment jsdom
// The routine card in the thread: its switch is the routine's own, read live from the routines list by id (never the card's
// snapshot), flips through route 53's toggle, and is not offered to someone who may not manage the routine.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { RoutineCard } from '../../agent/types'

const fake = vi.hoisted(() => ({
  setToggle: vi.fn(), went: [] as unknown[][],
  ctx: { S: 1, data: { routines: [] as unknown[] }, agent: { routinesExtra: [] as unknown[], toggles: {} as Record<string, boolean>, routinesDeleted: {} as Record<string, boolean> } },
}))
vi.mock('../../agent', () => ({ agent: { setToggle: fake.setToggle } }))
vi.mock('../../state/derive', async orig => ({ ...(await orig<object>()), flags: () => ({ pausedEff: false }) }))
vi.mock('../../state/store', () => {
  const ui = { go: (...a: unknown[]) => { fake.went.push(a) } }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui), useCtx: () => fake.ctx }
})
const { setNow } = await import('../../state/display')
setNow(() => 5000)
const { RoutinePart } = await import('./RoutinePart')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const card: RoutineCard = { id: 'rt_a', name: 'Stock check', freq: 'Daily', day: 'Daily', time: { hour: 6, minute: 0 }, next: at(Date.UTC(2030, 0, 1, 6)), note: '', change: 'created' }
const routine = (o: object = {}) => ({ id: 'rt_a', name: 'Stock check', freq: 'Daily', day: 'Daily', time: { hour: 6, minute: 0 }, next: card.next, canManage: true, need: 1, ...o })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.setToggle.mockReset().mockResolvedValue(undefined); fake.went = []
  fake.ctx.data.routines = []; fake.ctx.agent.routinesExtra = []; fake.ctx.agent.toggles = {}; fake.ctx.agent.routinesDeleted = {}
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })
const show = (of: RoutineCard = card) => act(async () => root.render(createElement(RoutinePart, { card: of })))
const fold = () => host.querySelector<HTMLButtonElement>('[data-routine-instruction] button')
const told = () => host.querySelector('[data-routine-instruction] pre')
const warning = () => host.querySelector('[data-hidden-characters]')
const sw = () => host.querySelector<HTMLElement>('[role="switch"]')

describe('RoutinePart', () => {
  test('before the list holds the routine there is no switch, only Open', async () => {
    await show()
    expect(sw()).toBeNull()
    expect(host.textContent).toContain('Created routine')
    host.querySelector<HTMLButtonElement>('button[aria-label^="Open routine"]')!.click()
    expect(fake.went).toEqual([['routines', { routineOpen: 'rt_a' }]])
  })
  test('the switch shows the list state, not the card, and flipping it turns the routine the other way', async () => {
    fake.ctx.data.routines = [routine()]; fake.ctx.agent.toggles = { 'r:rt_a': false }
    await show()
    expect(sw()?.getAttribute('aria-checked')).toBe('false')
    await act(async () => { sw()!.click() })
    expect(fake.setToggle).toHaveBeenCalledWith('r:rt_a', true)
  })
  test('a routine the agent made reads on with its next run and what it does, and one click on its switch turns it off', async () => {
    fake.ctx.data.routines = [routine({ what: 'Count the socks and tell me what is low.' })]
    await show()
    expect(host.querySelector('[data-routine-what]')?.textContent).toBe('Count the socks and tell me what is low.')
    expect(host.querySelector('[data-routine-what]')?.className).toContain('line-clamp-3')
    expect(host.querySelector('[data-routine-card]')?.getAttribute('data-routine-card')).toBe('on')
    expect(sw()?.getAttribute('aria-checked')).toBe('true')
    expect(host.textContent).toContain('Next run')
    await act(async () => { sw()!.click() })
    expect(fake.setToggle).toHaveBeenCalledWith('r:rt_a', false)
  })
  test('a routine the person may not manage has a switch that does nothing', async () => {
    fake.ctx.data.routines = [routine({ canManage: false })]
    await show()
    await act(async () => { sw()!.click() })
    expect(fake.setToggle).not.toHaveBeenCalled()
  })
  test.each(['created', 'updated'] as const)('a card for a routine the agent %s offers its instruction in a closed fold, whole and as plain text', async change => {
    const instruction = `**Read** the stock.\n\n  - then <b>tell</b> Sam\n${'Look again. '.repeat(300)}`
    fake.ctx.data.routines = [routine({ what: 'Counts the socks.', instruction })]
    await show({ ...card, change })
    expect(fold()?.textContent).toContain('What the agent was told')
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).not.toContain('Read')
    await act(async () => { fold()!.click() })
    expect(fold()?.getAttribute('aria-expanded')).toBe('true')
    expect(told()?.textContent).toBe(instruction)
    expect(told()?.children).toHaveLength(0)
    expect(host.querySelector('[data-routine-what]')?.textContent).toBe('Counts the socks.')
  })
  test('a later rewrite shows in the open fold: the text is the live routine\'s, never the card\'s', async () => {
    fake.ctx.data.routines = [routine({ instruction: 'Count the socks.' })]
    await show({ ...card, what: 'An older saved instruction.' })
    await act(async () => { fold()!.click() })
    expect(told()?.textContent).toBe('Count the socks.')
    fake.ctx.data.routines = [routine({ instruction: 'Count the hats.' })]
    await show({ ...card, what: 'An older saved instruction.' })
    expect(told()?.textContent).toBe('Count the hats.')
  })
  test.each([
    ['a zero-width space', 'Count the socks.\u200bThen the hats.'],
    ['a direction override', 'Count the socks.\u202eThen the hats.'],
    ['tag characters', 'Count the socks.\u{E0041}\u{E0042}'],
  ])('an instruction with %s is flagged with the fold closed and open, its text as stored', async (_, instruction) => {
    fake.ctx.data.routines = [routine({ instruction })]
    await show()
    expect(fold()?.getAttribute('aria-expanded')).toBe('false')
    expect(warning()?.textContent).toContain("characters you can't see")
    await act(async () => { fold()!.click() })
    expect(warning()).not.toBeNull()
    expect(told()?.textContent).toBe(instruction)
  })
  test('a clean instruction has no warning: line breaks, tabs, accents and emoji are plain text', async () => {
    fake.ctx.data.routines = [routine({ instruction: 'Count the socks.\r\n\t- caf\u00e9 \u2764\ufe0f' })]
    await show()
    expect(fold()).not.toBeNull()
    expect(warning()).toBeNull()
  })
  test("the demo's own routine, made in a task, folds the person's request", async () => {
    fake.ctx.agent.routinesExtra = [{ ...card, what: 'Every morning, count the socks.' }]
    await show()
    await act(async () => { fold()!.click() })
    expect(told()?.textContent).toBe('Every morning, count the socks.')
  })
  test('no fold when the viewer isn\'t sent the instruction, or the list doesn\'t hold the routine', async () => {
    await show({ ...card, what: 'An older saved instruction.' })
    expect(fold()).toBeNull()
    fake.ctx.data.routines = [routine({ canManage: false })]
    await show({ ...card, what: 'An older saved instruction.' })
    expect(fold()).toBeNull()
    expect(host.textContent).not.toContain('An older saved instruction.')
  })
  test('a deleted routine says so and has no switch', async () => {
    fake.ctx.data.routines = [routine({ instruction: 'Count the socks.' })]; fake.ctx.agent.routinesDeleted = { rt_a: true }
    await show()
    expect(sw()).toBeNull()
    expect(fold()).toBeNull()
    expect(host.textContent).toContain('Deleted')
  })
})
