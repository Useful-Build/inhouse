// The cards an answer can carry: a draft to approve, a table between hairlines, and the skill or routine it made. They load
// outside Today's first load (scripts/check-bundle.mjs): at idle, or before a stored chat's page that has one (card-code.ts).
import type { MessagePart } from '../../agent/types'
import { draftView } from '../../state/derive'
import { useCtx, useUi } from '../../state/store'
import { Button, Icon } from '../../ui'
import { cn } from '@/lib/utils'
import { Confirmation, ConfirmationButtons, ConfirmationResult } from '../../ui/agent/confirmation'
import { CONFIRMATION_SHEET } from '../../ui/agent/confirmation-sheet'
import { RoutinePart } from './RoutinePart'

const OPEN_LINK = 'flex flex-none items-center gap-0.5 text-base text-foreground-3 hover:text-foreground'
/** A routine or skill inside the answer's card: an inset block a step off the card. */
const INSET = 'box-border max-w-full rounded-2xl border border-divider bg-muted px-4 py-3.5'

function CardHead({ icon, iconSize = 21, tile = 'bg-primary', kicker, title, openLabel, onOpen }: {
  icon: string; iconSize?: number; tile?: string; kicker: string; title: string; openLabel: string; onOpen: () => void
}) {
  return (
    <div className="flex items-center gap-3">
      <span aria-hidden="true" className={cn('flex size-10 flex-none items-center justify-center rounded-full text-primary-foreground', tile)}>
        <Icon name={icon} size={iconSize} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm text-muted-foreground">{kicker}</div>
        <div className="text-md font-strong tracking-card wrap-anywhere">{title}</div>
      </div>
      <button type="button" onClick={onOpen} aria-label={`${openLabel}: ${title}`} className={OPEN_LINK}>
        Open<Icon name="chevron_right" size={18} />
      </button>
    </div>
  )
}

/** A draft the agent made for approval: its own card after the answer's, in the brand-tint sheet look Today's cards use. */
function ApprovalCard({ problemId }: { problemId: string }) {
  const ctx = useCtx()
  const approve = useUi(s => s.approve)
  const openProblem = useUi(s => s.openProblem)
  // A saved chat can name a draft the agent's data doesn't have now (another scenario, day one): say so, don't crash.
  if (!ctx.data.problems.some(p => p.id === problemId)) {
    return <div className={cn(CONFIRMATION_SHEET, 'text-sm text-muted-foreground')}>This draft isn't in today's list.</div>
  }
  const dv = draftView(ctx, problemId)
  const done = !!dv.approvedAt
  // Money and customer messages are approved from the panel, never with one tap.
  const sensitive = !!(dv.problem.draft.money || dv.problem.draft.customer)
  return (
    <Confirmation data-approval icon="edit_note" kicker="Drafted for your approval" title={dv.draftTitle} openLabel="Open draft"
      onOpen={() => openProblem(problemId)} body={dv.body} bodyLabel={dv.bodyLabel ?? undefined}>
      {!done && (
        <ConfirmationButtons>
          {sensitive
            ? <Button onClick={() => openProblem(problemId)}>Review</Button>
            : <>
                <Button onClick={() => { void approve(problemId) }}>{dv.cta}</Button>
                <Button variant="soft" onClick={() => openProblem(problemId)}>Review and edit</Button>
              </>}
        </ConfirmationButtons>
      )}
      {done && (
        <ConfirmationResult line={dv.approvedLine.replace(' · logged in Activity', '')} />
      )}
    </Confirmation>
  )
}

function TableCard({ table: t }: { table: Extract<MessagePart, { type: 'table' }>['table'] }) {
  return (
    <div className="box-border w-prose-measure max-w-full tabular-nums">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Icon name={t.icon ?? 'local_shipping'} size={16} className="text-foreground" />
        <b className="font-semibold text-foreground">{t.title}</b>· {t.summary}
      </div>
      {/* A wide table scrolls sideways inside the card instead of being cut, by keyboard too. The rows take the
          table's full width, so their lines run under every column. */}
      <div role="region" aria-label={`Table: ${t.title}`} tabIndex={0} className="mt-2 overflow-x-auto border-y border-divider">
        <div className="min-w-fit divide-y divide-divider">
        {t.rows.map(o => (
          <div key={o.order} className="flex min-h-10 items-center gap-2.5 text-sm">
            <span className="w-14 flex-none font-mono text-xs">{o.order}</span>
            <span className="w-14.5 flex-none text-muted-foreground">{o.age}</span>
            <span className="min-w-0 flex-1 text-foreground-2">{o.why}</span>
            <span className="w-12 flex-none text-right font-strong">{o.value}</span>
          </div>
        ))}
        </div>
      </div>
    </div>
  )
}

function SkillCard({ skill }: { skill: Extract<MessagePart, { type: 'skill' }>['skill'] }) {
  const go = useUi(s => s.go)
  return (
    <div className={cn(INSET, 'w-prose-measure')}>
      <CardHead icon="menu_book" iconSize={20} kicker="Created skill" title={skill.name} openLabel="Open skill" onOpen={() => go('skills')} />
      <div className="mt-3 text-base leading-normal text-foreground-2">{skill.desc}</div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {[`Reads ${skill.tools}`, skill.mode].map(c => (
          <span key={c} className="inline-flex h-7 items-center rounded-md bg-fill-hover px-2.5 text-xs">{c}</span>
        ))}
      </div>
    </div>
  )
}

export type MadePart = Extract<MessagePart, { type: 'approval' | 'table' | 'skill' | 'routine' }>

export function MadeCard({ part }: { part: MadePart }) {
  switch (part.type) {
    case 'approval': return <ApprovalCard problemId={part.problemId} />
    case 'table': return <TableCard table={part.table} />
    case 'skill': return <SkillCard skill={part.skill} />
    case 'routine': return <RoutinePart card={part.routine} />
  }
}
