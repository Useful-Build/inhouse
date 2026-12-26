// The one rewrite of an answer's text before the chat parses it as Markdown. Shared so the answer link check
// (shared/answer-links.ts) parses exactly the text the renderer does (src/screens/chat/markdown/renderer.tsx).

// Backticks with another one later on the line are inline code, never a fence.
const FENCE = /^\s{0,3}(`{3,}(?!.*`)|~{3,})/
// Only "> " (or a bare ">") starts a quote, so ">100 units" stays text. CommonMark would read it as a quote.
const BARE_QUOTE = /^(\s{0,3})>(?! |\s*$)/

/** Escapes a `>` that is not followed by a space (or the line's end) so it stays text. Fenced code is left as written. */
export function keepBareGreaterThan(text: string): string {
  let fence: string | null = null
  return text.split('\n').map(line => {
    const f = FENCE.exec(line)
    // A block ends at a fence of its own mark, at least as long as the one that opened it.
    if (f) { if (fence === null) fence = f[1]!; else if (f[1]!.startsWith(fence)) fence = null; return line }
    return fence === null ? line.replace(BARE_QUOTE, '$1\\>') : line
  }).join('\n')
}
