// @vitest-environment jsdom
// The approval card's answers (CardAnswers). Ways they could break, written first:
//  - the caption doesn't follow the pointer or the keyboard, or with nothing hovered it explains the main answer while
//    Always allow is offered (its covers line should show by default), or it comes back before the 60ms grace is up;
//  - Always allow's covers line isn't its description for a screen reader;
//  - a card that left waiting keeps a pressable answer (the keyboard could press it again), a held one takes a press, or a
//    card not read yet lets the pointer move the caption;
//  - Check each change has no caption;
//  - answers that change under the pointer (a read takes the hovered one away) leave the caption blank;
//  - with its key shown, an answer's name isn't its words (a speech command says what it reads), or has the letter in it;
//  - the answer going out isn't the one marked, or a click on a held answer reaches its handler;
//  - four answers are wider than the card, so they wrap where two or three sit on one line, or the tighter spacing for four leaks onto two or three.
import axe from 'axe-core'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { CHECK_EACH, answerable, buttonsOf } from './ask-card'
import type { Answer } from './ask-card'
import { CardAnswers } from './CardAnswers'
import type { CardAnswersProps } from './CardAnswers'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const COVERS = 'tagging orders “VIP”, up to 50 a day. Other tags still ask.'
const card = (o: Partial<ActionCard> = {}) => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'ask', state: 'waiting', title: 'Tag order 1042 VIP', lines: ['Tag: VIP'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, chatId: null,
  askedBy: 'm_A', approverKind: 'person', nudgeAlways: false, can: { ...NONE, allowOnce: true, alwaysAllow: true, deny: true }, ...o,
}) as unknown as ActionCard

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let pressed: string[]
beforeEach(() => { pressed = []; host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const show = (c: ActionCard, o: Partial<CardAnswersProps> = {}) => act(() => root.render(createElement(CardAnswers, {
  card: c, answers: buttonsOf(c), place: 'card', busy: false, kept: !answerable(c), pressed: null, onPress: (a: Answer) => { pressed.push(a.key) }, ...o,
})))
const caption = () => host.querySelector('[data-card-caption]')?.textContent
const answer = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')].find(b => b.textContent === label)!
const hover = (label: string) => act(() => { answer(label).dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
const leave = (label: string) => act(() => { answer(label).dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })) })

test('with the keys shown, each answer is still named by its words alone, and says its key', async () => {
  show(card(), { hints: true })
  expect([...host.querySelectorAll('kbd')].map(k => k.textContent)).toEqual(['A', 'C', 'N'])
  const { violations } = await axe.run(host, { runOnly: ['label-content-name-mismatch', 'button-name'] })
  expect(violations.map(v => v.id)).toEqual([])
  axe.setup(host)
  const names = [...host.querySelectorAll('button')].map(b => [axe.commons.text.accessibleText(b), b.getAttribute('aria-keyshortcuts')])
  axe.teardown()
  expect(names).toEqual([['Allow once', 'A'], ['Always allow', null], ['Change something', 'C'], ['No', 'N']])
})

describe('the caption', () => {
  test('says what Always allow covers by default, then what the answer you are on does, by pointer or keyboard', () => {
    show(card({ alwaysCovers: COVERS }))
    expect(caption()).toBe(`Always allow covers ${COVERS}`)
    hover('Allow once')
    expect(caption()).toBe('Just this one. It asks again next time.')
    act(() => answer('No').focus())
    expect(caption()).toBe('Nothing goes out.')
  })
  test('explains the main answer by default when Always allow covers nothing it can say', () => {
    show(card())
    expect(caption()).toBe('Just this one. It asks again next time.')
  })
  test('goes back to its default only once the pointer has been off the answers for 60ms', () => {
    vi.useFakeTimers()
    show(card({ alwaysCovers: COVERS }))
    hover('No')
    leave('No')
    expect(caption()).toBe('Nothing goes out.')
    act(() => { vi.advanceTimersByTime(60) })
    expect(caption()).toBe(`Always allow covers ${COVERS}`)
  })
  test("is Always allow's description, its covers line in the server's words", () => {
    show(card({ alwaysCovers: COVERS }))
    const id = answer('Always allow').getAttribute('aria-describedby')!
    expect(document.getElementById(id)?.textContent).toBe(`Always allow covers ${COVERS}`)
    expect(answer('Allow once').getAttribute('aria-describedby')).toBeNull()
  })
  test('Check each change has its own', () => {
    show(card({ state: 'needs_check', can: { ...NONE, resolve: true } }), { answers: [CHECK_EACH] })
    expect(caption()).toBe('Opens every change, to say for each whether it went out.')
    expect(answer('Check each change').getAttribute('aria-haspopup')).toBe('dialog')
  })
})

describe('what can be pressed', () => {
  test("its attributes are the card's own: a chat's answer rows and the sidebar's unread dot own data-answer and data-unread", () => {
    show(card(), { unread: true })
    expect(host.querySelectorAll('[data-card-answer]').length).toBeGreaterThan(0)
    expect(host.querySelector('[data-answer], [data-unread]')).toBeNull()
  })

  test('a waiting card presses; a card that left waiting keeps every answer it still draws disabled', () => {
    const waiting = card()
    show(waiting)
    act(() => answer('Allow once').click())
    expect(pressed).toEqual(['once'])
    for (const state of ['approved', 'sending', 'sent', 'failed', 'denied'] as const) {
      show({ ...waiting, state }, { answers: buttonsOf(waiting), pressed: 'once', going: state === 'approved' || state === 'sending' })
      expect([...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')].every(b => b.disabled)).toBe(true)
    }
  })
  test('a needs-a-check card still presses its answers', () => {
    show(card({ state: 'needs_check', can: { ...NONE, resolve: true } }))
    expect([...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')].map(b => [b.textContent, b.disabled])).toEqual([['It went out', false], ["It didn't go out", false]])
  })
  test('while a press is out the pressed answer is marked and none takes a press', () => {
    show(card(), { busy: true, pressed: 'deny' })
    expect([...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')].map(b => [b.disabled, b.hasAttribute('data-pressed')]))
      .toEqual([[true, false], [true, false], [true, false], [true, true]])
  })
  test('a card not read yet takes no press, and the pointer leaves its caption on the default', () => {
    show(card({ alwaysCovers: COVERS }), { unread: true })
    expect(answer('No').disabled).toBe(true)
    hover('No')
    expect(caption()).toBe(`Always allow covers ${COVERS}`)
  })
})

describe('how much room the answers take', () => {
  test('four answers take tighter spacing and bleed into the card padding, three keep the usual spacing and height', () => {
    show(card(), { hints: true })
    const row = host.querySelector('[data-answers]')!
    const four = [...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')]
    expect(four).toHaveLength(4)
    expect(row.className).toContain('-mx-2')
    expect(row.className).toContain('gap-0.5')
    expect(four.every(b => b.classList.contains('text-sm') && b.classList.contains('h-9'))).toBe(true)
    expect(four[0]!.classList.contains('px-3')).toBe(true)
    expect(four.slice(1).every(b => b.classList.contains('px-2.5'))).toBe(true)

    show(card({ kind: 'exact', can: { ...NONE, approve: true, deny: true } }), { hints: true })
    const threeRow = host.querySelector('[data-answers]')!
    const three = [...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')]
    expect(three).toHaveLength(3)
    expect(threeRow.className).not.toContain('-mx-2')
    expect(threeRow.className).not.toContain('gap-0.5')
    expect(three.every(b => b.classList.contains('text-base'))).toBe(true)
    expect(three[0]!.classList.contains('px-4')).toBe(true)
    expect(three.slice(1).every(b => b.classList.contains('px-3.5'))).toBe(true)
  })
})

describe('answers that change, and the one going out', () => {
  test('a hovered answer a read took away leaves the caption on the new answers, never blank', () => {
    show(card({ alwaysCovers: COVERS }))
    hover('Always allow')
    expect(host.querySelector('[data-cur]')?.textContent).toBe('Always allow')
    const check = card({ state: 'needs_check', can: { ...NONE, resolve: true } })
    show(check)
    expect(host.querySelectorAll('[data-card-caption]')).toHaveLength(1)
    expect(caption()).toBe('Marks it as sent.')
    expect(host.querySelector('[data-cur]')).toBeNull()
  })
  test('going out, the pressed answer stays marked with its arrow, the others step back, and no click reaches a handler', () => {
    const c = card({ can: { ...NONE, approve: true, deny: true }, kind: 'exact' })
    show(card({ state: 'approved', can: NONE }), { answers: buttonsOf(c), pressed: 'approve', going: true, kept: true })
    expect(host.querySelector('[data-answers]')?.hasAttribute('data-going')).toBe(true)
    expect(host.querySelector('[data-pressed]')?.textContent).toBe('Approve')
    expect(answer('Approve').hasAttribute('data-arrow')).toBe(true)
    expect(host.querySelector('[data-card-answer-captions]')?.hasAttribute('data-going')).toBe(true)
    for (const label of ['Approve', 'Change something', 'No']) act(() => answer(label).click())
    expect(pressed).toEqual([])
  })
  test('unread and busy are two looks: unread holds every answer with no mark, busy marks the pressed one', () => {
    show(card(), { unread: true })
    expect(host.querySelector('[data-answers]')?.hasAttribute('data-card-unread')).toBe(true)
    expect(host.querySelector('[data-answers]')?.hasAttribute('data-busy')).toBe(false)
    hover('No')
    expect(host.querySelector('[data-cur]')).toBeNull()
    show(card(), { busy: true, pressed: 'deny' })
    expect(host.querySelector('[data-answers]')?.hasAttribute('data-busy')).toBe(true)
    expect(host.querySelector('[data-pressed]')?.textContent).toBe('No')
  })
})
