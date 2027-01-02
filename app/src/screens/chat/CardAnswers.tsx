// An approval's answers (the approval card redesign, spec 4): the one main answer as a solid ink button with a small
// arrow, the others quiet, with a soft tint that follows the pointer and the keyboard between them, and one caption under
// them that says what the answer you're on does. The card (AskCard), its side panel (CardSheet) and a batch's full list
// (BatchSheet) draw the same answers. Which answers show, and what pressing one sends, is the caller's: this draws them.
// The looks and their motion are in index.css (`[data-answers]`), keyed on the data attributes set here.
import { useEffect, useId, useRef, useState } from 'react'
import type { HTMLAttributes, MouseEvent } from 'react'
import type { ActionCard } from '../../agent/types'
import { cn } from '@/lib/utils'
import { Kbd } from '../../ui'
import { alwaysCoversOf, captionOf } from './ask-card'
import type { Answer, CardButton, Hides } from './ask-card'

/** Leaving an answer only counts after this long, so moving across the row goes straight from one to the next. */
const LEAVE_GRACE_MS = 60
/** Said where a yes waits for the rest of what it covers. */
const WAITS_CAPTION = 'You can approve once every row has loaded.'
const isYes = (a: Answer) => a.kind === 'level' || (a.kind === 'answer' && a.choice !== 'deny')

export interface CardAnswersProps {
  /** The card whose words the captions use: the card the answers belong to (as it waited, after a press guessed on screen). Null for answers of no one card, which bring their own `captions`. */
  card: ActionCard | null
  captions?: Readonly<Record<string, string>>
  /** Where some of what goes out waits, if any does (ask-card.ts `captionOf`). */
  hides?: Hides
  /** Each answer's key is shown on it (Approvals, once a key was used). */
  hints?: boolean
  /** Labels long enough (a group's count) that three of them with their keys don't fit beside a second card. */
  long?: boolean
  /** Closer to what's above and under them, on a card of Approvals' one height. */
  snug?: boolean
  answers: readonly Answer[]
  /** Where the row sits: on the card (16px under what's above it, `data-card-actions`) or at a panel's foot (`data-sheet-actions`). */
  place: 'card' | 'sheet'
  /** A press is out: the pressed answer stays at .6, the others step back to .3, and none takes a press. */
  busy: boolean
  /** The card is drawn from what this tab saw last and not read yet: every answer at .5, none takes a press. */
  unread?: boolean
  /** Some of what a yes covers isn't loaded, on a panel that must show all of it: every yes waits, a No or a change doesn't. */
  waits?: boolean
  /** A phone's larger tap area for each answer (the panels' `TAP`). */
  tap?: string
  /** The card left waiting (and needs no check): every answer it still draws is disabled, from the keyboard too. */
  kept: boolean
  /** The answer pressed here, held while `busy`, or kept with its arrow out while the card goes out (`going`). */
  pressed: string | null
  /** The card goes out after a press here: the pressed answer stays, the others step back and the caption steps aside. */
  going?: boolean
  onPress: (a: Answer, e: MouseEvent<HTMLButtonElement>) => void
  /** Where a press begins, so an answer names the words that were on screen then (AskCard's `pressStart`). */
  pressStart?: (key: string) => HTMLAttributes<HTMLButtonElement>
  /** An answer's accessible name when its words alone don't say enough (the tool's level, Withdraw and the checks). */
  labelOf?: (a: Answer) => string | undefined
}

/** The key that gives each answer on Approvals. Never one for Always allow or a tool's level: those are pressed on purpose. */
const ANSWER_KEY: Readonly<Record<string, string>> = { approve: 'A', once: 'A', change: 'C', deny: 'N' }

export function CardAnswers({ card, captions, hides, hints = false, long = false, snug = false, answers, place, busy, unread = false, waits = false, tap, kept, pressed, going = false, onPress, pressStart, labelOf }: CardAnswersProps) {
  const coversId = useId()
  // The answer the pointer or the keyboard is on, and the one it was on before: the tint leaves toward where you went and
  // arrives from where you came. Not yet read, the card ignores both (no tint, the caption stays on its default).
  const [on, setOn] = useState<{ cur: string | null; was: string | null }>({ cur: null, was: null })
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (leave.current) clearTimeout(leave.current) }, [])
  const enter = (key: string) => {
    if (leave.current) clearTimeout(leave.current)
    setOn(o => (o.cur === key ? o : { cur: key, was: o.cur ?? key }))
  }
  const away = () => {
    if (leave.current) clearTimeout(leave.current)
    leave.current = setTimeout(() => setOn(o => (o.cur === null ? o : { cur: null, was: o.cur })), LEAVE_GRACE_MS)
  }

  const held = busy || unread || going
  // Four answers, or a group's three with their keys on them, can be wider than their card or the side sheet, so No wraps alone.
  // Their type and quiet padding step down together (the connected tool's longer label and a sheet's footer included).
  const tight = answers.length >= 4 || (hints && long)
  // A card of Approvals' one height is wide enough for more of it, until the keys are drawn too.
  const roomy = tight && snug && !hints
  const keys = answers.map(a => a.key)
  // Only answers still drawn count: answers that changed under the pointer (a read took one away) leave nothing on.
  const onCur = on.cur !== null && keys.includes(on.cur) ? on.cur : null
  // Pressed here: the pressed answer is the one marked; otherwise the one the pointer or keyboard is on.
  const cur = going || busy ? pressed : unread ? null : onCur
  const was = unread || on.was === null || !keys.includes(on.was) ? null : on.was
  const step = keys.indexOf(cur ?? '') - keys.indexOf(was ?? cur ?? '')
  const covers = card && alwaysCoversOf(card, answers.filter((a): a is CardButton => a.kind !== 'list'))
  const main = answers.find(a => a.primary) ?? answers[0]
  // With nothing hovered the caption explains Always allow when it's offered (its covers line), else the main answer.
  const shown = !unread && onCur !== null ? onCur : covers !== null ? 'always' : main?.key
  return (
    <>
      <div className={cn('flex flex-wrap items-center gap-1 gap-y-1.5', place === 'card' && (snug ? 'pt-2.5' : 'pt-4'))} data-answers data-busy={busy || undefined} data-card-unread={unread || undefined}
        data-going={going || undefined} {...(place === 'card' ? { 'data-card-actions': '' } : { 'data-sheet-actions': '' })}>
        {answers.map(a => {
          const isCur = a.key === cur
          // The tint grows from the side you came from, and the one you left shrinks toward the side you went.
          const fromEnd = (isCur && step < 0) || (a.key === was && !isCur && step > 0)
          const arrow = a.primary && ((going || busy) ? a.key === pressed : !unread && a.key === onCur)
          return (
            <button key={a.key} type="button" disabled={held || kept || (waits && isYes(a))} data-card-answer={a.key} data-primary={a.primary || undefined}
              data-cur={isCur || undefined} data-from-end={fromEnd || undefined} data-arrow={arrow || undefined}
              data-pressed={((going || busy) && a.key === pressed) || undefined}
              className={cn('relative isolate inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3.5 text-base font-medium whitespace-nowrap text-foreground-2',
                a.primary && 'bg-primary px-4 font-semibold text-primary-foreground shadow-answer',
                tight && 'gap-1 px-1 text-sm', tight && a.primary && 'px-2', roomy && (a.primary ? 'px-3' : 'px-2.25'), waits && isYes(a) && 'opacity-50', tap)}
              {...pressStart?.(a.key)}
              onPointerEnter={() => enter(a.key)} onPointerLeave={away}
              onFocus={() => enter(a.key)} onBlur={e => { away(); pressStart?.(a.key).onBlur?.(e) }}
              onClick={e => onPress(a, e)}
              aria-label={labelOf?.(a)} aria-keyshortcuts={hints ? ANSWER_KEY[a.key] : undefined} aria-haspopup={a.kind === 'list' ? 'dialog' : undefined} aria-describedby={covers !== null && a.key === 'always' ? coversId : undefined}>
              {!a.primary && <span aria-hidden="true" data-card-answer-tint />}
              {a.label}
              {/* Out of the answer's name, which stays its words: aria-keyshortcuts says the key. */}
              {hints && ANSWER_KEY[a.key] && <span aria-hidden="true" className="inline-flex"><Kbd className={cn('h-4.5 min-w-4.5 border-transparent bg-fill text-foreground-3', a.primary && 'bg-primary-foreground/15 text-primary-foreground')}>{ANSWER_KEY[a.key]}</Kbd></span>}
              {a.primary && <span aria-hidden="true" data-card-answer-arrow><span data-card-answer-stem /><span data-card-answer-head /></span>}
            </button>
          )
        })}
      </div>
      {/* Visual help, one sentence for the answer you're on: only Always allow's covers line is read, as its description. */}
      <p aria-hidden="true" className={cn('m-0 grid min-h-5 text-approval-meta leading-normal text-pretty wrap-anywhere text-muted-foreground', snug ? 'mt-2' : 'mt-2.5')} data-card-answer-captions
        data-going={going || undefined}>
        {answers.map(a => {
          const c = waits && isYes(a) ? { lead: '', text: WAITS_CAPTION } : card ? captionOf(card, a.key, hides) : { lead: '', text: captions?.[a.key] ?? '' }
          const isOn = a.key === shown
          return (
            <span key={a.key} id={a.key === 'always' && covers !== null ? coversId : undefined} data-caption-line
              data-on={isOn || undefined} data-card-caption={isOn ? '' : undefined}>
              {c.lead && <b className="font-semibold text-foreground-3">{c.lead}</b>}{c.text}
            </span>
          )
        })}
      </p>
    </>
  )
}
