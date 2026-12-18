// How the demo agent's answer words arrive (mock-chat.ts `writeLive`), as the product's live lane sends them.

/** The demo's words come as the product's model writes them: a few words every 50 ms, a text in about a second at most. */
export const WORDS_EVERY_MS = 50
const WORD_STEPS = 20

/** A text cut where the demo's model would send its pieces: whole words (with the space after each), about 20 pieces at most. */
export function wordPieces(text: string): string[] {
  if (text === '') return []
  const words = text.match(/\s*\S+\s*/g) ?? [text]
  const per = Math.max(1, Math.ceil(words.length / WORD_STEPS))
  const out: string[] = []
  for (let i = 0; i < words.length; i += per) out.push(words.slice(i, i + per).join(''))
  return out.join('') === text ? out : [text]
}
