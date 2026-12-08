// A tool tile's letters, apart from the Tools page's rules (view.ts): ToolMark draws them in the composer, which loads
// with Today, so this stays small and the page's rules load with the page.

/** Two letters for the tile: the first letters of the first two words, else the first two letters. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(w => w !== '')
  const letters = words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? '').slice(0, 2)
  return letters.toUpperCase()
}
