// A team rule the agent proposed, as its card in the chat that proposed it. The words are the proposal's own; how it stands
// is the server's, read when the card shows and again when the team's memory changes. An Admin approves or rejects it here
// through the same call as Settings > Team memory, at the revision these words had, so a proposal that moved is never
// decided by a press on its old words. The card then shows the new words and leaves the decision to Team memory: a
// second click meant for the old words must not land on ones the person hasn't read.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { ProposalStanding, ProposedRule } from '../../agent/types'
import { useAgentData, useUi } from '../../state/store'
import { cn } from '@/lib/utils'
import { Button, Icon } from '../../ui'
import { ACTION_CARD, KICKER_TONE } from './ask-look'
import { CardAnswers } from './CardAnswers'
import { kindOf, RULE_ANSWERS, RULE_CAPTIONS, RULE_TITLE, ruleLook, ruleOf } from './memory-rule'

const LABEL = 'm-0 text-approval-meta text-muted-foreground'
const WORDS = 'm-0 mt-0.5 text-base leading-prose text-pretty whitespace-pre-wrap wrap-anywhere'

/** The exact words: a change's old ones first, then the new. */
function RuleWords({ rule }: { rule: ProposedRule }) {
  if (rule.was === undefined) return <p className={cn(WORDS, 'mt-3 text-foreground')} data-rule-text>{rule.text}</p>
  return (
    <dl className="m-0 mt-3 grid gap-2.5">
      <div><dt className={LABEL}>Now</dt><dd className={cn(WORDS, 'text-foreground-3')} data-rule-was>{rule.was}</dd></div>
      <div><dt className={LABEL}>Change to</dt><dd className={cn(WORDS, 'text-foreground')} data-rule-text>{rule.text}</dd></div>
    </dl>
  )
}

export function MemoryCard({ rule }: { rule: ProposedRule }) {
  const { key, rev } = rule
  // What a read answers follows the person's role, so a changed role reads again.
  useAgentData()
  const approves = agent.me()?.can.approveMemory === true
  const openSettings = useUi(s => s.openSettings)
  const [standing, setStanding] = useState<ProposalStanding | null>(() => agent.memoryStandingNow?.(key, rev) ?? null)
  const [failed, setFailed] = useState(false)
  const [pressed, setPressed] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  // The latest read's number: an answer from one a later read replaced is dropped, so a decided card never waits again.
  const latest = useRef(0)

  const read = useCallback((): Promise<void> => {
    const mine = ++latest.current
    return agent.memoryProposal(key, rev).then(s => {
      if (mine !== latest.current) return
      setStanding(s)
      setFailed(false)
    }, (e: unknown) => {
      if (mine !== latest.current) return
      console.warn('Inhouse: could not read how a proposed rule stands.', e)
      setFailed(true)
    })
  }, [key, rev])
  useEffect(() => { void read() }, [read, approves])
  // How it ended can't change, so a settled card stops listening. With `now`, an Admin's card shows what waits, which can.
  const settled = standing !== null && standing.state !== 'waiting' && standing.now === undefined
  useEffect(() => (settled ? undefined : agent.onChanged(['memory'], () => { void read() })), [read, settled])

  const decide = (answer: string) => {
    setPressed(answer)
    // The pressed button is disabled now, which would drop the keyboard's place.
    headingRef.current?.focus()
    // Refused or lost, the client has told the person why; the read says how the proposal stands either way.
    void agent.reviewMemory(key, rev, answer === 'approve')
      .catch((e: unknown) => { console.warn('Inhouse: the decision on a proposed rule was refused.', e) })
      .then(read)
      .finally(() => setPressed(null))
  }

  const kind = kindOf(rule)
  const look = standing && ruleLook(kind, standing)
  const now = standing?.now
  const checking = approves && standing === null && !failed
  const decides = standing?.state === 'waiting' && now?.rev === rev
  const newer = standing?.state === 'replaced' && now ? ruleOf(now) : null
  const open = standing === null || standing.state === 'waiting'
  return (
    <div role="group" aria-labelledby={titleId} data-rule-card={newer ? 'changed' : standing?.state ?? 'loading'} className={ACTION_CARD}>
      <div className="flex min-h-4.5 min-w-0 items-center gap-1.5 text-approval-meta text-muted-foreground">
        <Icon name="bookmarks" size={16} className="flex-none" />
        <span className="mr-1 font-medium whitespace-nowrap text-foreground-2">Team memory</span>
        {look && <span className={KICKER_TONE[look.tone]} data-rule-kicker>{look.kicker}</span>}
      </div>
      <h3 id={titleId} ref={headingRef} tabIndex={-1} className="m-0 mt-3 rounded-xs text-approval-title leading-tight font-semibold tracking-approval-title text-balance">{RULE_TITLE[kind]}</h3>
      <div aria-hidden="true" className="mt-3 h-px bg-divider" />
      <RuleWords rule={rule} />
      {decides && now.note !== undefined && <p className="m-0 mt-2.5 text-approval-meta font-medium text-warning-text" data-rule-note>{now.note}</p>}
      <p aria-live="polite" className={cn('m-0 text-sm leading-normal text-foreground-3', checking ? 'sr-only' : (look?.line || standing === null) && 'mt-3')} data-rule-line>
        {look ? look.line : failed ? null : 'Checking how this stands.'}
      </p>
      {newer && (
        <div data-rule-newer>
          {newer.retiring === true && <p className={cn(LABEL, 'mt-3')}>{RULE_TITLE.retire}</p>}
          <RuleWords rule={newer} />
          <Button variant="outline" className="mt-4 border-border-strong" onClick={() => openSettings('team-memory')}>Open team memory</Button>
        </div>
      )}
      {failed && open ? (
        <div className="flex flex-wrap items-center gap-3 pt-4 text-sm text-destructive" role="alert">
          <span className="min-w-0 flex-1">Couldn't check how this stands.</span>
          <Button variant="outline" className="border-border-strong" onClick={() => { setFailed(false); void read() }}>Try again</Button>
        </div>
      ) : (decides || checking) && (
        <CardAnswers unread={checking} card={null} captions={RULE_CAPTIONS[kind]} answers={RULE_ANSWERS} place="card" busy={pressed !== null} kept={false} pressed={pressed}
          onPress={a => decide(a.key)} labelOf={a => `${a.label}: ${rule.text}`} />
      )}
    </div>
  )
}
