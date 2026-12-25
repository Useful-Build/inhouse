// "Change something" on a waiting approval: what should be different, in the approver's own words. Sending it declines the
// card with those words, and the agent drafts it again as a new one. The card, its side panel and a batch's full list draw
// the same form in place of their answers; what it's sent with is theirs. Loaded with its first opening.
import { useEffect, useId, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { ownWords, QUESTION_ANSWER_MAX_CHARS } from '../../../shared/question-answers'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { IN_CHANNEL } from './in-channel'

/** The characters left are said once this few are. */
const LEFT_SHOWN = 100
/** What someone may be writing in. */
const WRITES = 'textarea, input:not([type="checkbox"], [type="radio"]), [contenteditable="true"]'
const BUTTON = 'inline-flex h-9 items-center justify-center rounded-lg text-base whitespace-nowrap disabled:opacity-50'

export function ChangeForm({ text, onText, busy, onSend, onCancel, inChannel = false, className }: {
  /** What's typed. The card holds it, so it's still there after a Cancel, a refused send, and in the card's panels. */
  text: string
  onText: (text: string) => void
  /** An answer is on its way, or the card isn't read yet: nothing sends. */
  busy: boolean
  onSend: (note: string) => void
  onCancel: () => void
  /** The task's thread is in a Slack channel (`ActionCard.inChannel`). */
  inChannel?: boolean | undefined
  className?: string
}) {
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  // A refused send opens the form again, maybe long after: whoever writes somewhere else by then goes on there.
  useEffect(() => {
    const el = field.current
    if (!el || document.activeElement?.matches(WRITES)) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  const note = ownWords(text)
  const left = QUESTION_ANSWER_MAX_CHARS - text.length
  const send = () => { if (note !== '' && !busy) onSend(note) }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
  }
  return (
    <form data-change-form className={cn('flex flex-col', className)} onSubmit={e => { e.preventDefault(); send() }} onKeyDown={onKeyDown}>
      <label htmlFor={`${id}-t`} className="text-base font-medium text-foreground">What should change?</label>
      <Textarea ref={field} id={`${id}-t`} value={text} onChange={e => onText(e.target.value)} rows={3} maxLength={QUESTION_ANSWER_MAX_CHARS} aria-describedby={`${id}-c`} className="mt-2 max-h-50 bg-window-surface" />
      <div className="mt-3 flex items-center gap-1">
        <button type="submit" disabled={busy || note === ''} className={cn(BUTTON, 'bg-primary px-4 font-semibold text-primary-foreground shadow-answer transition hover:opacity-86')}>Send change</button>
        <button type="button" onClick={onCancel} className={cn(BUTTON, 'px-3.5 font-medium text-foreground-2 transition-colors hover:bg-answer-tint')}>Cancel</button>
        {left <= LEFT_SHOWN && <span role="status" className="ml-auto text-approval-meta text-muted-foreground tabular-nums">{`${fmtCount(left, display())} left`}</span>}
      </div>
      <p id={`${id}-c`} className="m-0 mt-2.5 text-approval-meta leading-normal text-muted-foreground">You'll get a new card to approve. Nothing goes out until then.{inChannel && ` ${IN_CHANNEL}`}</p>
    </form>
  )
}
