// How a finding card shares its height, which is fixed: a fact's value takes up to three lines (its CSS clamp), the detail
// gives up whole lines for it, and nothing else on the card moves. A card with a chart sits tighter above it (the
// `card-chart` variant, src/index.css), and the chart gives way to the words, never the other way round.

/**
 * Sets the line clamps from the laid-out sizes. The detail always keeps a line: on a card so full that a third line of a
 * value would take the last one, values go back to two. Then the detail drops to the lines that fit, with the ellipsis,
 * and is never cut through a line. `chart`: shown only while the detail loses no line to it, so a card too full for it is the
 * card it would be without one.
 */
export function fitCardLines(detail: HTMLElement, values: Iterable<HTMLElement>, chart?: HTMLElement | null): void {
  // 2px of slack: heights are whole pixels and lines aren't.
  const lines = () => Math.floor((detail.clientHeight + 2) / parseFloat(getComputedStyle(detail).lineHeight))
  const cut = () => detail.scrollHeight > detail.clientHeight
  detail.style.webkitLineClamp = ''
  for (const v of values) v.style.webkitLineClamp = ''
  if (chart) {
    chart.hidden = false
    chart.hidden = lines() < 3 && cut()
  }
  if (lines() < 1 && cut()) for (const v of values) v.style.webkitLineClamp = '2'
  if (lines() < 3 && cut()) detail.style.webkitLineClamp = String(Math.max(1, lines()))
}
