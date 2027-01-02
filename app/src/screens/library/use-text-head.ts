// The start of a Library file's text, for a preview drawn from it (a text file's card, a chart's card and window): read
// once it's wanted, a few at a time across the page, and kept for the visit. A preview that goes before its text came
// gives its place up, so the ones on screen never wait behind it.
import { useEffect, useState } from 'react'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { PANEL_READ_DEADLINE_MS } from '../chat/panel/limits'
import { checkRead } from './check-read'
import { turns } from './in-turn'
import { CHART_TEXT_BYTES, readTextHead } from './text-head'
import type { TextHead } from './text-head'

/** Texts read at once, across every card on the page. */
const AT_ONCE = 6
const inTurn = turns(AT_ONCE, PANEL_READ_DEADLINE_MS)

/** Texts read, by file id and revision, for the visit. */
const heads = new Map<string, TextHead>()

/** The text, null while it's on its way (or not `wanted` yet), or 'failed'. A chart's is the whole of it. */
export function useTextHead(file: LibraryFile, wanted: boolean): TextHead | 'failed' | null {
  const { id, chart } = file
  const textCut = file.textCut === true
  // A list or an answer that carries the text cuts it where a card does, which is no use to a chart.
  const text = chart && textCut ? undefined : file.text
  const key = `${id}:${file.rev}`
  const [failed, setFailed] = useState<string | null>(null)
  const [, setRead] = useState<string | null>(null)
  useEffect(() => {
    // An upload's or a restore's own answer carries the text: kept, so the next read of the list doesn't blank the card.
    if (text !== undefined) { heads.set(key, { text, cut: textCut }); return }
    const url = agent.fileDownloadUrl(id)
    if (!wanted || url === null || heads.has(key)) return
    const ctl = new AbortController()
    inTurn(() => readTextHead(url, ctl.signal, chart ? CHART_TEXT_BYTES : undefined), ctl.signal).then(
      head => { heads.set(key, head); if (!ctl.signal.aborted) { setRead(key); setFailed(null) } },
      (e: unknown) => {
        if (ctl.signal.aborted) return
        // Not kept: tried again the next time it's wanted. The abort ends a read that ran past its deadline.
        ctl.abort()
        console.warn("Inhouse: could not read a Library file's text.", e)
        setFailed(key)
        checkRead(id)
      },
    )
    return () => ctl.abort()
  }, [key, id, chart, text, textCut, wanted])
  if (text !== undefined) return { text, cut: textCut }
  return heads.get(key) ?? (failed === key ? 'failed' : null)
}
