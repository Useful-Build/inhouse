// A gallery card's preview of a text file (Markdown, CSV, JSON, plain text), drawn from the file's first 16 KB. The list
// doesn't carry it, so the card reads it once it is within a screen of the view: a few at a time across the page, kept for
// the visit, and a card scrolled away before its text came gives its place up, so the ones on screen never wait behind it.
// The sheet has one size blank, drawn or failed, so nothing moves. A file that can't be read shows its type's icon.
import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { useNear } from '@/lib/use-near'
import { PANEL_READ_DEADLINE_MS } from '../chat/panel/limits'
import { checkRead } from './check-read'
import { filesScroller } from './files-scroller'
import { turns } from './in-turn'
import { BlankFace, CodeFace, CsvFace, IconFace, MarkdownFace, TextFace } from './Previews'
import { readTextHead } from './text-head'
import type { TextHead } from './text-head'

/** The type badges whose card shows the file's text (the server's `TEXT_PREVIEW_TYPES`). */
export const TEXT_CARDS: ReadonlySet<string> = new Set(['MD', 'CSV', 'TXT', 'JSON'])

/** Texts read at once, across every card on the page. */
const AT_ONCE = 6
const inTurn = turns(AT_ONCE, PANEL_READ_DEADLINE_MS)

/** Texts read, by file id and revision, for the visit. */
const heads = new Map<string, TextHead>()

export function TextCard({ file, tile }: { file: LibraryFile; tile: RefObject<HTMLElement | null> }) {
  const near = useNear(tile, filesScroller, true)
  const { id, type, text, textCut } = file
  const key = `${id}:${file.rev}`
  const [got, setGot] = useState<{ key: string; head: TextHead | null } | null>(null)
  useEffect(() => {
    // An upload's or a restore's own answer carries the text: kept, so the next read of the list doesn't blank the card.
    if (text !== undefined) { heads.set(key, { text, cut: textCut === true }); return }
    const url = agent.fileDownloadUrl(id)
    if (!near || url === null || heads.has(key)) return
    const ctl = new AbortController()
    inTurn(() => readTextHead(url, ctl.signal), ctl.signal).then(
      head => { heads.set(key, head); if (!ctl.signal.aborted) setGot({ key, head }) },
      (e: unknown) => {
        if (ctl.signal.aborted) return
        // Not kept: tried again the next time the card comes near. The abort ends a read that ran past its deadline.
        ctl.abort()
        console.warn("Inhouse: could not read a gallery card's text.", e)
        setGot({ key, head: null })
        checkRead(id)
      },
    )
    return () => ctl.abort()
  }, [key, id, text, textCut, near])
  const head = text !== undefined ? { text, cut: textCut === true } : heads.get(key)
  if (!head) return got?.key === key ? <IconFace type={type} /> : <BlankFace />
  if (type === 'MD') return <MarkdownFace text={head.text} />
  if (type === 'CSV') return <CsvFace text={head.text} cut={head.cut} />
  if (type === 'TXT') return <TextFace text={head.text} />
  return <CodeFace text={head.text} json={type === 'JSON'} />
}
