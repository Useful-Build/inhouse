/**
 * Puts the keyboard on a card's heading once its answer is in, since the button pressed is gone. Only if it's still on that
 * card or on nothing: a reply can take a while, and the person may be writing on another card by then.
 */
export function focusBack(heading: HTMLElement | null): void {
  const at = document.activeElement
  if (heading !== null && (at === null || at === document.body || heading.closest('[role="group"]')?.contains(at))) heading.focus()
}
