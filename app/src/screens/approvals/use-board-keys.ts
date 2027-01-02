// Approvals from the keyboard: Up and Down move from one request to the next, A approves the one the keyboard is on, N says no
// and C asks for a change; on a question, a number picks that answer. A key presses the answer the card itself draws, so it can
// do no more than the card offers. With a card's panel open the same keys answer there, and Up and Down scroll it. Nothing
// while typing, with a modifier or in any other dialog or menu, and a held key answers nothing.
import { useEffect, useEffectEvent, useState } from 'react'
import type { RefObject } from 'react'
import { isKey } from '../../shell/shortcuts'

/** What each key presses, by the answer's own key: never Always allow, a tool's level or a check. */
const ANSWERS = [
  ['a', '[data-card-answer="approve"], [data-card-answer="once"]'], ['n', '[data-card-answer="deny"]'], ['c', '[data-card-answer="change"]'],
] as const
const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
/** A card's panel, on top of the page: the card's answers are at its foot. */
const PANEL = '[data-card-sheet], [data-batch-sheet]'
/** How far Up and Down scroll a panel's list: about two rows. */
const SCROLL_PX = 88
const TYPES = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** `held`: the cards only just moved, so no key answers one yet. Returns whether a key was used. */
export function useBoardKeys(board: RefObject<HTMLElement | null>, held: boolean): boolean {
  const [used, setUsed] = useState(false)
  const press = (e: KeyboardEvent, answer: string | undefined, within: Element | null | undefined) => {
    const button = answer === undefined ? null : within?.querySelector<HTMLButtonElement>(answer)
    // A panel's answers are out of reach for a moment as it opens.
    if (!button || button.disabled || button.closest('[inert]')) return
    // C opens a field that takes the keyboard: the letter itself must not land in it.
    e.preventDefault()
    setUsed(true)
    button.click()
  }
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const root = board.current, at = document.activeElement
    if (!root || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const over = [...document.querySelectorAll<HTMLElement>(OVER)]
    const panel = over.length === 1 && over[0]!.matches(PANEL) ? over[0]! : null
    if (panel !== null) {
      if (at?.closest(TYPES)) return
      const list = panel.querySelector<HTMLElement>('[data-sheet-list]')
      // A list that holds the keyboard scrolls by itself.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (list && !list.contains(at)) { e.preventDefault(); list.scrollBy({ top: e.key === 'ArrowDown' ? SCROLL_PX : -SCROLL_PX }) } return }
      if (!e.repeat) press(e, ANSWERS.find(([k]) => isKey(e, k))?.[1], panel)
      return
    }
    if (at !== null && at !== document.body && at.id !== 'main' && !root.contains(at)) return
    if (at?.closest(TYPES) || over.length > 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const rows = [...root.querySelectorAll<HTMLElement>('[data-request]')]
      const from = rows.findIndex(r => r.contains(at))
      const i = from >= 0 ? from : rows.findIndex(r => r.hasAttribute('data-at'))
      const to = rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (!to) return
      e.preventDefault()
      setUsed(true)
      to.focus()
      return
    }
    if (e.repeat || held) return
    // Only on the page's current card, the one that shows its keys: a press that never became a click focuses a card but doesn't make it that.
    press(e, /^[1-9]$/.test(e.key) ? `[data-question-option="${e.key}"]` : ANSWERS.find(([k]) => isKey(e, k))?.[1], at?.closest('[data-request][data-at]'))
  })
  useEffect(() => {
    const on = (e: KeyboardEvent) => onKey(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  return used
}
