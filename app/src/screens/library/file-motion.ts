// The file window's two moves on a computer: it grows out of the tile (or row) it was opened from, and a file stepped to
// slides in from its side (index.css `file-step`). Neither runs with reduced motion.

/** What a file opened from the list grows out of: its tile in the gallery, else its row. */
export const openerOf = (id: string): HTMLElement | null => {
  const file = document.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(id)}"]`)
  return file?.querySelector<HTMLElement>('[data-tile]') ?? file
}

/** Grows `win`, already in its place, out of `from`. */
export function growFrom(win: HTMLElement, from: HTMLElement): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const a = from.getBoundingClientRect(), b = win.getBoundingClientRect()
  const dx = a.left + a.width / 2 - b.left - b.width / 2, dy = a.top + a.height / 2 - b.top - b.height / 2
  win.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${a.width / b.width}, ${a.height / b.height})` }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.22, 1, .36, 1)' })
}
