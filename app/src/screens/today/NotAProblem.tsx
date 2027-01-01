// A Today card's why side: "Not a problem" turns the card to ask why, in one tap or a few words, then offers a rule in
// plain words. Nothing is a rule until its sentence is confirmed. Loaded with the first press, outside Today's first load.
import { cn } from '@/lib/utils'
import { useLayoutEffect, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import type { Problem } from '../../../shared/contract/problem'
import { KIND_KEYS } from '../../../shared/contract/today-kinds'
import { RULES_FULL } from '../../../shared/contract/error-codes'
import { CHECK_RULES_MAX, JUST_THIS_ONCE, KIND_REASONS, RULE_SKUS_MAX, RULE_WORDS_MAX, plainLine, ruleSentence, type KindReason } from '../../../shared/contract/today-reasons'
import { logFailure } from '../../state/store-helpers'
import { useUi } from '../../state/store'
import type { SavedRule } from '../../state/today-day'
import { cardClicks, rulesGone as waitForRules, setCardAside, takeRuleBack, undoAside } from '../../state/today-visit'
import { Button, Icon, Window } from '../../ui'
import { SMALL_LABEL } from './small-label'

/** What the person settled on: `why` when they said, and the rule they saved with it. */
export interface WhyAnswer { why?: string; rule?: SavedRule }

/** Why a rule wasn't saved, for the card to say. The card stays, so nothing is lost. */
const refusal = (e: unknown): { text: string; full: boolean } =>
  e instanceof AgentError && e.reason === RULES_FULL ? { text: `The check already follows ${CHECK_RULES_MAX} rules, the most it can. Remove one first.`, full: true }
    : { text: "The rule couldn't be saved. Try again.", full: false }

/** Outside the ring the same question opens in a window. A late save belongs only to the still-open question. */
export function WhyWindow({ id, about, onBack, onDone }: {
  id: string; about: NonNullable<Problem['leaveOut']>; onBack: () => void; onDone: () => void
}) {
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const answer = (a: WhyAnswer) => {
    setCardAside(id, 'dismissed', { ...a, saved: () => useUi.getState().showToast(a.rule ? 'Rule saved.' : 'Dismissed for today.', { icon: 'check_circle', undo: () => undoAside(id) }) })
    onDone()
  }
  const hold = () => {
    const clicks = cardClicks(id)
    return (a: WhyAnswer) => {
      if (active.current && clicks === cardClicks(id)) answer(a)
      else if (a.rule?.added) void takeRuleBack(a.rule.id)
    }
  }
  return <Window label="Not a problem" size="md" onClose={onBack}>
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-5">
      <WhySide about={about} open rulesGone={waitForRules} onBack={onBack} onAnswer={answer} holdAnswer={hold} />
    </div>
  </Window>
}

export function WhySide({ about, open, rulesGone, onBack, onAnswer, holdAnswer }: {
  about: NonNullable<Problem['leaveOut']>
  /** The card faces the person with this side. */
  open: boolean
  /** Today's `rulesGone`, handed in: imported here, the bundler would split it out of Today's first load as one more file. */
  rulesGone: () => Promise<void>
  onBack: () => void
  onAnswer: (answer: WhyAnswer) => void
  /** Called at the press of Save the rule: what takes the answer once the rule is saved, however late that is. */
  holdAnswer: () => (answer: WhyAnswer) => void
}) {
  // A kind only a newer server names has no words here for a rule: it can still be set aside.
  const kind = KIND_KEYS.find(k => k === about.kind)
  const reasons = kind ? KIND_REASONS[kind].reasons : []
  const [said, setSaid] = useState<KindReason | null>(null)
  const [own, setOwn] = useState('')
  const [saving, setSaving] = useState(false)
  const [refused, setRefused] = useState<{ text: string; full: boolean } | null>(null)
  // Turning to it, and each step, starts at the heading for the keyboard and a screen reader.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (open) heading.current?.focus({ preventScroll: true }) }, [open, said])
  const say = (r: KindReason | null) => { setRefused(null); setSaid(r) }
  const sayOwn = () => {
    const words = plainLine(own)
    if (words) say(reasons.find(r => r.words === words) ?? { label: words, words })
  }

  if (said === null || !kind) {
    return (
      <Side back="Back to the card" onBack={onBack}>
        <h2 ref={heading} tabIndex={-1} className="m-0 mt-3 text-xl font-semibold tracking-stat outline-none">Why isn't this a problem?</h2>
        <div className="mt-3.5 flex flex-col gap-1.5">
          {reasons.map(r => (
            <button key={r.words} type="button" data-reason={r.words} onClick={() => say(r)}
              className="flex h-10 w-full items-center rounded-ring-note bg-muted pr-3 pl-3.5 text-left text-base font-medium text-foreground transition-colors hover:bg-fill">{r.label}</button>
          ))}
          {kind && <div className="flex h-10 items-center gap-2 rounded-ring-note border border-input bg-card pr-1 pl-3.5 focus-within:border-border-strong">
            {/* The stage around the card can't be selected, which in Safari would also stop typing here. */}
            <input value={own} onChange={e => setOwn(e.target.value)} onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) sayOwn() }}
              aria-label="Your own words" placeholder="Something else" maxLength={RULE_WORDS_MAX} data-own-reason
              className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base text-foreground outline-none select-text" />
            <button type="button" aria-label="Next" onClick={sayOwn} className="grid size-8 place-items-center rounded-full text-foreground-3 transition-colors hover:bg-fill"><Icon name="arrow_forward" size={16} /></button>
          </div>}
        </div>
        <div className="flex-1" />
        <Button variant="outline" size="lg" className="w-fit" onClick={() => onAnswer({})}>{JUST_THIS_ONCE}</Button>
      </Side>
    )
  }

  const rule = { kind, words: said.words, skus: KIND_REASONS[kind].bySku ? about.skus.slice(0, RULE_SKUS_MAX) : [] }
  const save = async () => {
    if (saving) return
    setSaving(true)
    setRefused(null)
    const answer = holdAnswer()
    try {
      await rulesGone()
      const { rule: saved, added } = await agent.checkRules.add(rule)
      answer({ why: said.label, rule: { id: saved.id, added, said: rule } })
    } catch (e) {
      logFailure('could not save the rule')(e)
      setRefused(refusal(e))
      setSaving(false)
    }
  }
  return (
    <Side back="Back" onBack={() => say(null)}>
      <h2 ref={heading} tabIndex={-1} className="m-0 mt-3 text-xl font-semibold tracking-stat outline-none">Leave these out from now on?</h2>
      {/* A rule that names many products scrolls here, so the answers always show. */}
      <div className="mt-1.5 min-h-0 flex-1 overflow-y-auto">
        <p className="m-0 text-today-lead leading-body wrap-break-word text-foreground-3">You said: {said.label.replace(/\.$/, '')}.</p>
        <div className="mt-4 rounded-xl bg-draft-sheet px-4 py-3.5">
          <div className="text-sm text-muted-foreground">The rule</div>
          <div data-rule-sentence className="mt-1 text-lg leading-snug font-medium wrap-break-word">{ruleSentence(rule)}.</div>
        </div>
        <p className="m-0 mt-3 text-sm leading-body text-muted-foreground">The next check follows it. Today still says how many it left out.</p>
      </div>
      {refused && (
        <p role="alert" className="m-0 mt-2 text-sm leading-body text-warning-text">
          {refused.text}{refused.full && <>{' '}<button type="button" onClick={() => useUi.getState().openPop('rules')} className="font-semibold underline underline-offset-3">See the rules</button></>}
        </p>
      )}
      <div className="mt-3 flex items-center gap-1">
        <Button size="lg" data-save-rule aria-disabled={saving || undefined} onClick={() => void save()}>{saving ? 'Saving' : 'Save the rule'}</Button>
        <Button variant="ghost" size="lg" onClick={() => { if (!saving) onAnswer({ why: said.label }) }}>{JUST_THIS_ONCE}</Button>
      </div>
    </Side>
  )
}

function Side({ back, onBack, children }: { back: string; onBack: () => void; children: ReactNode }) {
  return (
    <>
      <div className="flex items-center gap-2">
        <span className={cn('flex-1', SMALL_LABEL)}>Not a problem</span>
        <button type="button" onClick={onBack} className="-mr-2 h-7.5 rounded-full px-2.5 text-note font-medium text-foreground-3 transition-colors hover:bg-fill">{back}</button>
      </div>
      {children}
    </>
  )
}
