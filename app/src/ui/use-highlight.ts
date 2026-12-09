// Code as highlighted lines, once the shared highlighter (lib/highlight.ts) has read it. Until then, and for text with
// no grammar, too long, or still being written, it's null and the caller shows the plain text: the highlight only adds
// colour, so nothing moves when it lands.
import { useEffect, useState } from 'react'
import type { Lang } from '@/lib/highlight-lang'
import type { Token } from '@/lib/highlight'

export function useHighlight(code: string, lang: Lang | null, on = true): Token[][] | null {
  const [got, setGot] = useState<{ code: string; lang: Lang; lines: Token[][] } | null>(null)
  useEffect(() => {
    if (!on || lang === null) return
    let live = true
    import('@/lib/highlight')
      .then(m => m.highlight(code, lang))
      .then(
        lines => { if (live && lines) setGot({ code, lang, lines }) },
        // The plain text stays; a grammar that can't load (a deploy replaced its chunk) shouldn't take the code with it.
        e => console.error('Inhouse: could not highlight a code block.', e),
      )
    return () => { live = false }
  }, [code, lang, on])
  return on && got && got.code === code && got.lang === lang ? got.lines : null
}
