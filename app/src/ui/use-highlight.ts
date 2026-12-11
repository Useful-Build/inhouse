// Code as highlighted lines, once the shared highlighter (lib/highlight.ts) has read it. Until then, and for text with
// no grammar, too long, or still being written, it's null and the caller shows the plain text: the highlight only adds
// colour, so nothing moves when it lands. Lines highlighted before in this tab come from a small cache from the first
// render, so code shown again (a chat opened again) is coloured in its first frame.
import { useEffect, useState } from 'react'
import type { Lang } from '@/lib/highlight-lang'
import type { Token } from '@/lib/highlight'

/** How many blocks the cache keeps, and how many characters of code across them (a code file can be 50,000). */
export const TOKEN_CACHE_BLOCKS = 200
export const TOKEN_CACHE_CHARS = 1_000_000

/** Highlighted lines by language and code, least recently used out first, held to `blocks` blocks and `chars` characters of code. */
export function tokenCache(blocks = TOKEN_CACHE_BLOCKS, chars = TOKEN_CACHE_CHARS) {
  // A Map keeps insertion order: a hit is moved to the end, so the first entry is the least recently used.
  const kept = new Map<string, { code: string; lines: Token[][] }>()
  let held = 0
  const keyOf = (code: string, lang: Lang) => `${lang}\n${code}`
  return {
    get(code: string, lang: Lang): Token[][] | undefined {
      const key = keyOf(code, lang)
      const hit = kept.get(key)
      if (hit === undefined) return undefined
      kept.delete(key)
      kept.set(key, hit)
      return hit.lines
    },
    set(code: string, lang: Lang, lines: Token[][]): void {
      const key = keyOf(code, lang)
      const old = kept.get(key)
      if (old !== undefined) { kept.delete(key); held -= old.code.length }
      kept.set(key, { code, lines })
      held += code.length
      for (const [oldest, entry] of kept) {
        if ((kept.size <= blocks && held <= chars) || kept.size === 1) break
        kept.delete(oldest)
        held -= entry.code.length
      }
    },
    /** How many blocks, and how many characters of code, it holds. */
    get size() { return { blocks: kept.size, chars: held } },
  }
}

const cache = tokenCache()

type Got = { code: string; lang: Lang; lines: Token[][] } | null
function cached(code: string, lang: Lang | null): Got {
  if (lang === null) return null
  const lines = cache.get(code, lang)
  return lines === undefined ? null : { code, lang, lines }
}

export function useHighlight(code: string, lang: Lang | null, on = true): Token[][] | null {
  const [got, setGot] = useState<Got>(() => (on ? cached(code, lang) : null))
  useEffect(() => {
    if (!on || lang === null) return
    const hit = cached(code, lang)
    // Already drawn from the cache on the first render: no second render for the same lines.
    if (hit) { setGot(g => (g?.code === code && g.lang === lang ? g : hit)); return }
    let live = true
    import('@/lib/highlight')
      .then(m => m.highlight(code, lang))
      .then(
        lines => {
          if (!lines) return
          cache.set(code, lang, lines)
          if (live) setGot({ code, lang, lines })
        },
        // The plain text stays; a grammar that can't load (a deploy replaced its chunk) shouldn't take the code with it.
        e => console.error('Inhouse: could not highlight a code block.', e),
      )
    return () => { live = false }
  }, [code, lang, on])
  return on && got && got.code === code && got.lang === lang ? got.lines : null
}
