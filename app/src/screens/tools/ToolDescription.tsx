// A tool's description in a Permissions row: one line, cut with an ellipsis, as plain text (shared/tool-text.ts). Only a line
// that is cut gets "Show more", which opens the whole text in place, paragraphs kept, with "Show less" under it.
// The text and the button keep their places in the tree as it opens and closes, so focus stays on the button. While
// Permissions is searched, the words searched for are marked in it.
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '../../ui'
import { marked, readableText } from '../../../shared/tool-text'

/** Text with the words searched for (lower case) marked. */
export function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return <>{marked(text, words).map((p, i) => (p.hit ? <mark key={i} className="rounded-xs bg-brand-tint px-px text-brand-text">{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}</>
}

export function ToolDescription({ text, of, mark, className }: {
  /** The description as the server sent it. */
  text: string
  /** The tool's name, for the button's accessible name ("Show more of Search channels"). */
  of: string
  /** The words a search is for (lower case), marked where they show. */
  mark?: readonly string[]
  className?: string
}) {
  const id = useId()
  const plain = useMemo(() => readableText(text), [text])
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const line = useRef<HTMLSpanElement>(null)
  // The line keeps 1px spare (`pr-px`), so a text that exactly fits never rounds up to a cut one.
  // Measured while closed, and again whenever the row's width changes (a narrower window cuts a line that fit).
  useLayoutEffect(() => {
    const el = line.current
    if (open || !el) return
    const measure = () => setCut(el.scrollWidth > el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [plain, open])
  if (plain === '') return null
  return (
    <div data-tool-description={open ? 'open' : 'closed'} className={cn('flex min-w-0', open ? 'flex-col items-start gap-1' : 'items-baseline gap-2', className)}>
      <span ref={line} id={id} className={open ? 'whitespace-pre-line wrap-anywhere' : 'min-w-0 flex-1 truncate pr-px'}>{mark !== undefined && mark.length > 0 ? <Marked text={plain} words={mark} /> : plain}</span>
      {(cut || open) && (
        <Button variant="link" size="sm" className="flex-none text-brand-text" aria-expanded={open} aria-controls={id}
          aria-label={`${open ? 'Show less' : 'Show more'} of ${of}`} onClick={() => setOpen(o => !o)}>
          {open ? 'Show less' : 'Show more'}
        </Button>
      )}
    </div>
  )
}
