/** How far down the view the page being read has to have reached: a third, so a page counts once it fills most of it. */
const READING_LINE = 1 / 3

/**
 * The page (from 1) a scrolled PDF is on: the last one whose top is above the reading line, or the last page of all at
 * the end of the scroll (a short last page never gets up to the line). `tops` are the pages' tops from the view's top,
 * in order; `left` is how far the view can still scroll.
 */
export function pageInView(tops: readonly number[], height: number, left: number): number {
  // Zoomed, a view at its end can report a fraction of a pixel left.
  if (left <= 1) return tops.length
  return Math.max(1, tops.filter(top => top <= height * READING_LINE).length)
}
