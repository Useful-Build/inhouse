import type { KeyboardEvent } from 'react'

/** Left and Right move along a menu's choices that stand side by side. Radix's own keys in a menu are Up and Down alone. */
export function stepAlong(e: KeyboardEvent<HTMLElement>): void {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (step === 0) return
  const choices = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
  choices[choices.findIndex(c => c === document.activeElement) + step]?.focus()
}
