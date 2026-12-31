/**
 * Focuses a text field with the caret after its text. A field that opens with text in it (a prefilled task from "Edit in a
 * task") would otherwise start with the caret at 0 in some browsers, so the person types in front of the prefill.
 */
export function focusAtEnd(el: Pick<HTMLTextAreaElement, 'focus' | 'value' | 'setSelectionRange'>, options?: FocusOptions): void {
  el.focus(options)
  el.setSelectionRange(el.value.length, el.value.length)
}

/** Focuses the "+" button of a composer's box, whatever its label says it does. */
export const focusAttach = (box: HTMLElement | null): void => box?.querySelector<HTMLElement>('[data-composer-attach]')?.focus()
