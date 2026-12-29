// Where dictated text goes in the composer's draft.

/** Where dictated text lands: at `start` to `end` of `value` (a selection is replaced), with a space kept between it and the words around it (none before punctuation). */
export function insertAtCursor(value: string, text: string, start: number, end: number): { value: string; caret: number } {
  const s = Math.min(Math.max(0, start), value.length)
  const e = Math.min(Math.max(s, end), value.length)
  const before = value.slice(0, s)
  const after = value.slice(e)
  const lead = before !== '' && !/\s$/.test(before) ? ' ' : ''
  const trail = after !== '' && !/^[\s.,;:!?)]/.test(after) ? ' ' : ''
  return { value: `${before}${lead}${text}${trail}${after}`, caret: before.length + lead.length + text.length }
}
