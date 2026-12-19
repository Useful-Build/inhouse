// A Library delete card's body (the agent asks to delete files, library_delete): each file's name, type and size as
// the server found them when it made the card, then Delete or Keep. QuestionCard.tsx draws it in place of a question's
// options, in the chat and on Approvals alike, and CardSteps.tsx under its folded step once settled. Nothing is deleted before the person's Delete: the agent's turn waits on
// it, and Keep (or no answer) leaves every file where it is. A name is the file's own text, drawn as text and whole
// (wrapped, never cut): it is what the person is saying yes to.
import { useEffect, useRef } from 'react'
import type { LibraryDeleteCard } from '../../../shared/contract/questions'
import { LIBRARY_DELETE, LIBRARY_KEEP } from '../../../shared/library-delete-card'
import { cn } from '@/lib/utils'
import { Button } from '../../ui'

export function LibraryDeleteBody({ card, open, busy, onAnswer, className }: { card: LibraryDeleteCard; open: boolean; busy: boolean; onAnswer: (choice: string) => void; className?: string }) {
  const one = card.files.length === 1
  const rootRef = useRef<HTMLDivElement>(null)
  // Whether the keyboard was inside this card: focusin sets it, a blur to a real element outside clears it (a blur to
  // nowhere, from a button going disabled or away, leaves it, so the settle below can still tell where it was).
  const inside = useRef(false)
  const shown = useRef(open)
  useEffect(() => {
    const was = shown.current
    shown.current = open
    if (!was || open || !inside.current) return
    inside.current = false
    // Focus already somewhere real (the card's heading, or wherever the person moved it): leave it there.
    const active = document.activeElement
    if (active !== null && active !== document.body && !rootRef.current?.contains(active)) return
    const heading = rootRef.current?.closest('[data-question]')?.querySelector<HTMLElement>('h3[tabindex="-1"]')
    ;(heading ?? rootRef.current)?.focus()
  }, [open])
  return (
    <div ref={rootRef} tabIndex={-1} data-library-delete className={cn('mt-3 flex flex-col gap-1.5 text-sm outline-none', className)}
      onFocus={() => { inside.current = true }}
      onBlur={e => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) inside.current = false }}>
      <ul aria-label={one ? 'File to delete' : 'Files to delete'} className="m-0 flex list-none flex-col gap-1 p-0">
        {card.files.map(f => (
          <li key={f.id} data-delete-file={f.id} className="flex min-w-0 items-baseline gap-3">
            <span className="min-w-0 flex-1 wrap-anywhere text-foreground-2">{f.name}</span>
            <span className="flex-none text-muted-foreground">{f.type} · {f.size}</span>
          </li>
        ))}
      </ul>
      {open && (
        <div className="mt-1.5 flex flex-wrap gap-2">
          <Button variant="destructive" disabled={busy} onClick={() => onAnswer(LIBRARY_DELETE)}>{one ? 'Delete file' : `Delete ${card.files.length} files`}</Button>
          <Button variant="soft" disabled={busy} onClick={() => onAnswer(LIBRARY_KEEP)}>{one ? 'Keep it' : 'Keep them'}</Button>
        </div>
      )}
    </div>
  )
}
