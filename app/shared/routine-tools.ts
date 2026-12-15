// The tools each picked routine reads, by routine id, as plain values: shared/picks.ts builds its routine cards from it,
// and New Task checks a stored routine card against the tools read now without loading the question tables.
export const ROUTINE_TOOLS = {
  'monday-review': ['shopify'],
  'sell-out-daily': ['shopify'],
  'friday-refunds': ['shopify', 'stripe'],
  'support-morning': ['gorgias'],
  'warehouse-daily': ['shipbob'],
  'returns-weekly': ['loopreturns'],
  'ads-monday': ['triplewhale'],
} as const satisfies Record<string, readonly string[]>

/** Whether a routine card (`routine:<id>`) reads only tools in `readable`. An id this build doesn't know never fits. */
export function routineReadable(cardId: string, readable: readonly string[]): boolean {
  const id = cardId.replace(/^routine:/, '')
  const tools: readonly string[] | undefined = Object.hasOwn(ROUTINE_TOOLS, id) ? ROUTINE_TOOLS[id as keyof typeof ROUTINE_TOOLS] : undefined
  return tools !== undefined && tools.every(t => readable.includes(t))
}
