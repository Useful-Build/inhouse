// Counts what a run asks of the Markdown parser: its calls and the characters it read, so a test holds the work as a
// count, not in milliseconds. A test mocks the parser with it (types only here, or the mock would load itself):
// `vi.mock('mdast-util-from-markdown', async real => (await import('./testing/parser-work.ts')).countedParser(await real()))`.
type Parser = typeof import('mdast-util-from-markdown')

/** The counter itself, for a run that ends later (`parserWork` counts one that ends at once). */
export const parsed = { calls: 0, chars: 0 }

/** The parser's module with each call counted. */
export const countedParser = (m: Parser): Parser => ({
  ...m,
  fromMarkdown: ((value: string, ...rest: unknown[]) => {
    parsed.calls++
    parsed.chars += value.length
    return (m.fromMarkdown as (...a: unknown[]) => unknown)(value, ...rest)
  }) as unknown as Parser['fromMarkdown'],
})

/** Counts the parser's work in `run` alone. */
export const parserWork = <T>(run: () => T): { out: T; calls: number; chars: number } => {
  parsed.calls = 0
  parsed.chars = 0
  const out = run()
  return { out, calls: parsed.calls, chars: parsed.chars }
}
