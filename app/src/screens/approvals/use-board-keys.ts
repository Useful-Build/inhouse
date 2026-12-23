// Approvals from the keyboard: Up and Down move from one request to the next, A approves the one the keyboard is on, N says no
// and C asks for a change. A key presses the answer the card itself draws, so it can do no more than the card offers. Nothing
// while typing, with a modifier or in a dialog or menu, and a held key answers nothing.
import { useEffect, useEffectEvent, useState } from 'react'
import type { RefObject } from 'react'
import { isKey } from '../../shell/shortcuts'

/** What each key presses, by the answer's own key: never Always allow, a tool's level or a check. */
const ANSWERS = [
  ['a', '[data-card-answer="approve"], [data-card-answer="once"]'], ['n', '[data-card-answer="deny"]'], ['c', '[data-card-answer="change"]'],
] as const
const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
const TYPES = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** `held`: the cards only just moved, so no key answers one yet. Returns whether a key was used. */
export function useBoardKeys(board: RefObject<HTMLElement | null>, held: boolean): boolean {
  const [used, setUsed] = useState(false)
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const root = board.current, at = document.activeElement
    if (!root || e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if (at !== null && at !== document.body && at.id !== 'main' && !root.contains(at)) return
    if (at?.closest(TYPES) || document.querySelector(OVER)) return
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
    const answer = ANSWERS.find(([k]) => isKey(e, k))
    // Only on the page's current card, the one that shows its keys: a press that never became a click focuses a card but doesn't make it that.
    const button = answer && at?.closest('[data-request][data-at]')?.querySelector<HTMLButtonElement>(answer[1])
    if (!button || button.disabled) return
    // C opens a field that takes the keyboard: the letter itself must not land in it.
    e.preventDefault()
    setUsed(true)
    button.click()
  })
  useEffect(() => {
    const on = (e: KeyboardEvent) => onKey(e)
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
  return used
}
