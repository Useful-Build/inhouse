// The demo's drafted fix as the approval card every other request has: the same shell, meta line, title, rows and answers.
// Its About line opens the finding it fixes, in the review window; a draft that isn't low risk is approved there.
import { draftView, memberFor, riskLabel, userName } from '../../state/derive'
import { display } from '../../state/display'
import { useCtx, useUi } from '../../state/store'
import { fmtTime } from '../../lib/format'
import { isUrgent } from '../../ui/severity'
import { cn } from '@/lib/utils'
import { Icon, LogoTile } from '../../ui'
import { ArgList } from '../chat/ArgList'
import type { Answer } from '../chat/ask-card'
import { ACTION_CARD } from '../chat/ask-look'
import { CardAnswers } from '../chat/CardAnswers'

const CAPTIONS = { approve: 'It goes out now, exactly as shown.', review: 'Opens the draft in full. It’s approved there.', change: 'Opens the draft to change it before it goes out.', deny: 'Nothing goes out.' }

export function DraftCard({ id, low, hints, onReview, onEdit }: { id: string; low: boolean; hints: boolean; onReview: () => void; onEdit: () => void }) {
  const ctx = useCtx()
  const approve = useUi(s => s.approve)
  const setAside = useUi(s => s.setAside)
  const dv = draftView(ctx, id)
  const p = dv.problem
  const approver = dv.approverNote ? dv.approverNote.split('. ')[0]!.replace(/\.?$/, '.') : null
  const named = approver ? memberFor(ctx.data, approver, userName(ctx))?.name : undefined
  const risk = low ? null : riskLabel(dv)
  const answers: Answer[] = [
    { kind: 'answer', choice: 'approve', label: low ? dv.cta : 'Review draft', primary: true, key: low ? 'approve' : 'review' },
    // A Slack post has no Edit (the product's card goes out as written).
    ...(p.draft.kind !== 'Slack post' ? [{ kind: 'change', label: 'Edit', primary: false, key: 'change' } as const] : []),
    { kind: 'answer', choice: 'deny', label: "Don't send", primary: false, key: 'deny' },
  ]
  return (
    <div role="group" aria-labelledby={`draft-${id}`} data-draft-card={id} className={cn(ACTION_CARD, 'w-full')}>
      <div className="flex min-h-4.5 min-w-0 items-center gap-1.5 text-approval-meta text-muted-foreground">
        {p.logos.slice(0, 1).map(l => <LogoTile key={l} k={l} size="meta" />)}
        <span className="mr-1 font-medium whitespace-nowrap text-foreground-2">{dv.kind}</span>
        <span className="min-w-0">{isUrgent(p.sev) ? 'Urgent' : 'Needs your approval'}</span>
        <span className="ml-auto pl-2.5 text-approval-small whitespace-nowrap tabular-nums">{fmtTime(p.draftedAt, display())}</span>
      </div>
      <h3 id={`draft-${id}`} tabIndex={-1} className="m-0 mt-3 text-approval-title leading-tight font-semibold tracking-approval-title text-balance wrap-anywhere outline-none">{dv.draftTitle}</h3>
      <div aria-hidden="true" className="mt-3 h-px bg-divider" />
      <button type="button" data-about={p.id} onClick={onReview} className="mt-2.5 flex items-center gap-1.5 self-start text-left text-sm text-foreground-3 transition-colors hover:text-foreground">
        <Icon name="wb_twilight" size={15} className="flex-none" /><span>About: {p.title}</span><Icon name="chevron_right" size={14} className="flex-none" />
      </button>
      <ArgList rows={dv.lines.map(([label, value]) => ({ label, value, rawLabel: false, rawValue: false }))} className="mt-2" />
      {dv.body && (
        <div className="mt-3 rounded-xl bg-draft-sheet px-4 py-3.5 text-base leading-prose whitespace-pre-line text-foreground-2 wrap-anywhere">
          <div className="mb-1 text-sm text-muted-foreground">{dv.bodyLabel}</div>
          {dv.body}
        </div>
      )}
      {risk && <p className="m-0 mt-2.5 text-approval-meta font-medium text-warning-text">{risk}</p>}
      {p.lapsed && <p className="m-0 mt-2.5 text-sm leading-normal text-warning-text">{p.lapsed}</p>}
      <p className="m-0 mt-2.5 text-sm leading-normal text-muted-foreground">{`From ${dv.sourceNames}.`}{approver && named ? ` ${approver}` : ''}</p>
      <CardAnswers card={null} captions={CAPTIONS} answers={answers} place="card" hints={hints} busy={false} kept={false} pressed={null}
        onPress={a => { if (a.key === 'approve') void approve(id); else if (a.key === 'deny') setAside(id, 'declined'); else if (a.key === 'change') onEdit(); else onReview() }} />
    </div>
  )
}
