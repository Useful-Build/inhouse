// Which of the hub's read tools the model gets with its definition up front, not found through tool search. A tool turn
// then skips the model call tool search costs (1.1 to 2.0 s), and pays the tools' definitions in every prompt instead:
// the cap below keeps that to about 2,500 tokens, and a definition in the prompt's cached head costs a fraction after
// the first turn. Docs read 2026-12-16: https://code.claude.com/docs/en/agent-sdk/tool-search (a tool not marked
// `alwaysLoad` is deferred; tool selection gets worse past 30 to 50 loaded tools, so the cap is far below that).
import { ALWAYS_LOAD_META_KEY } from '../mcp/registry.ts'

/** The `_meta` a preloaded tool's entry carries. */
export const PRELOAD_META = { [ALWAYS_LOAD_META_KEY]: true } as const

/** The most tools preloaded for one connected app, and the most across all of them. */
export const PRELOAD_PER_APP_MAX = 4
export const PRELOAD_TOTAL_MAX = 6
/** The most characters of the preloaded entries (as listed, JSON): the Shopify pack's four search tools are about 8,100. */
export const PRELOAD_MAX_CHARS = 10_000

type Listed = { name: string; source?: string; trust: 'own' | 'trusted' | 'untrusted' }

/**
 * The names to preload, from the list in the order the hub gave it. A tool qualifies when it is a search over an app
 * (its name ends `_search`: the one rule that picks what the traffic asks for, since orders, products, returns and
 * refunds searches are most of the read calls in the morning check) and the app is the brand's own or one it marked
 * trusted: an untrusted app's tool, with a description and schema nobody here wrote, stays deferred. `chars` is a tool's
 * listed entry's length; a tool that would pass the character cap is left out, never cut.
 */
export function preloadNames<T extends Listed>(tools: readonly T[], chars: (t: T) => number): Set<string> {
  const names = new Set<string>()
  const perApp = new Map<string, number>()
  let used = 0
  for (const t of tools) {
    if (names.size >= PRELOAD_TOTAL_MAX) break
    if (t.trust === 'untrusted' || !t.name.endsWith('_search')) continue
    const app = t.source ?? ''
    if ((perApp.get(app) ?? 0) >= PRELOAD_PER_APP_MAX) continue
    const size = chars(t)
    if (used + size > PRELOAD_MAX_CHARS) continue
    names.add(t.name)
    perApp.set(app, (perApp.get(app) ?? 0) + 1)
    used += size
  }
  return names
}
