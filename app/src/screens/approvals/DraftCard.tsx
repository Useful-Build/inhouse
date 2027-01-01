// The demo's drafted fix as the approval card every other request has: the same shell, meta line, title, rows and answers.
// Its About line opens the finding it fixes, in the review window.
import { useState } from 'react'
import type { MouseEvent } from 'react'
import { draftView } from '../../state/derive'
import { display } from '../../state/display'
import { useCtx, useUi } from '../../state/store'
import { fmtTime } from '../../lib/format'
import { isUrgent } from '../../ui/severity'
import { cn } from '@/lib/utils'
import { Icon, LogoTile } from '../../ui'
import { ArgList } from '../chat/ArgList'
import { FIRST_CAPTION } from '../chat/ask-card'
import type { Answer } from '../chat/ask-card'
import { ACTION_CARD } from '../chat/ask-look'
import { CardAnswers } from '../chat/CardAnswers'
import { FrameBody, FRAMED, FrameLine } from '../chat/CardFrame'
import { DetailPanel } from '../chat/DetailPanel'
import { FRAME_ROWS } from '../chat/frame-rows'
import type { FrameRow } from '../chat/frame-rows'
import { rememberTrigger } from '../../ui/dialogs'

const CAPTIONS = { approve: 'It goes out now, exactly as shown.', change: 'Opens the draft to change it before it goes out.', deny: 'Nothing goes out.' }

export function DraftCard({ id, hints, onReview, onEdit }: { id: string; hints: boolean; onReview: () => void; onEdit: () => void }) {
  const ctx = useCtx()
  const approve = useUi(s => s.approve)
  const setAside = useUi(s => s.setAside)
  // On a computer every card is one height (CardFrame.tsx); a phone draws it in full.
  const framed = !useUi(s => s.phone)
  const [hides, setHides] = useState(false)
  const [panel, setPanel] = useState(false)
  const openPanel = (e: MouseEvent<HTMLButtonElement>) => { rememberTrigger(e.currentTarget); setPanel(true) }
  const dv = draftView(ctx, id)
  const p = dv.problem
  const answers: Answer[] = [
    { kind: 'answer', choice: 'approve', label: dv.cta, primary: true, key: 'approve' },
    // A Slack post has no Edit (the product's card goes out as written).
    ...(p.draft.kind !== 'Slack post' ? [{ kind: 'change', label: 'Edit', primary: false, key: 'change' } as const] : []),
    { kind: 'answer', choice: 'deny', label: "Don't send", primary: false, key: 'deny' },
  ]
  // Everything it sends, in the order the draft has it: on a computer the card shows three rows at most, the panel all of them.
  const rows: FrameRow[] = [...dv.lines, ...(dv.body ? [[dv.bodyLabel, dv.body] as const] : [])].map(([label, value]) => (label === null ? { kind: 'line', text: value } : { kind: 'input', label, short: label, value, wide: true }))
  // What can't be taken back is read whole before the yes, in the panel.
  const viaPanel = framed && hides && !p.draft.rev
  const press = (place: 'card' | 'sheet') => (a: Answer, e: MouseEvent<HTMLButtonElement>) => {
    if (a.key === 'approve' && place === 'card' && viaPanel) { openPanel(e); return }
    setPanel(false)
    if (a.key === 'approve') void approve(id)
    else if (a.key === 'deny') setAside(id, 'declined')
    else onEdit()
  }
  const kicker = isUrgent(p.sev) ? 'Urgent' : 'Needs your approval'
  const logo = p.logos.slice(0, 1).map(l => <LogoTile key={l} k={l} size="meta" />)
  const about = (
    <button type="button" data-about={p.id} onClick={() => { setPanel(false); onReview() }} className="mt-2.5 flex flex-none items-center gap-1.5 self-start text-left text-sm text-foreground-3 transition-colors hover:text-foreground">
      <Icon name="wb_twilight" size={15} className="flex-none" /><span>About: {p.title}</span><Icon name="chevron_right" size={14} className="flex-none" />
    </button>
  )
  const notes = <>
    {p.lapsed && <p className="m-0 mt-2.5 flex-none text-sm leading-normal text-warning-text">{p.lapsed}</p>}
    <p className={cn('m-0 flex-none text-sm leading-normal text-muted-foreground', framed ? 'mt-1.5' : 'mt-2.5')}>{`From ${dv.sourceNames}.`}</p>
  </>
  return (
    <div role="group" aria-labelledby={`draft-${id}`} data-draft-card={id} className={cn(ACTION_CARD, 'w-full', framed && FRAMED)}>
      <div className="flex min-h-4.5 min-w-0 items-center gap-1.5 text-approval-meta text-muted-foreground">
        {logo}
        <span className="mr-1 font-medium whitespace-nowrap text-foreground-2">{dv.kind}</span>
        <span className="min-w-0">{kicker}</span>
        <span className="ml-auto pl-2.5 text-approval-small whitespace-nowrap tabular-nums">{fmtTime(p.draftedAt, display())}</span>
      </div>
      <h3 id={`draft-${id}`} tabIndex={-1} className={cn('m-0 text-approval-title leading-tight font-semibold tracking-approval-title text-balance wrap-anywhere outline-none', framed ? 'mt-2.5' : 'mt-3')}>{dv.draftTitle}</h3>
      <div aria-hidden="true" className="mt-3 h-px flex-none bg-divider" />
      {about}
      {framed ? (
        <FrameBody title={dv.draftTitle} fit={`${id}|${hints}|${dv.body ?? ''}`} total={rows.length} message={rows.length === 1 && dv.body ? dv.body : null}
          rows={rows.slice(0, FRAME_ROWS).map((r, i) => <FrameLine key={i} row={r} />)} notes={notes} onMore={openPanel} onHides={setHides} />
      ) : <>
        <ArgList rows={dv.lines.map(([label, value]) => ({ label, value, rawLabel: false, rawValue: false }))} className="mt-2" />
        {dv.body && (
          <div className="mt-3 rounded-xl bg-draft-sheet px-4 py-3.5 text-base leading-prose whitespace-pre-line text-foreground-2 wrap-anywhere">
            <div className="mb-1 text-sm text-muted-foreground">{dv.bodyLabel}</div>
            {dv.body}
          </div>
        )}
        {notes}
      </>}
      <CardAnswers card={null} captions={viaPanel ? { ...CAPTIONS, approve: FIRST_CAPTION } : CAPTIONS} answers={answers} place="card" hints={hints} snug={framed} busy={false} kept={false} pressed={null} onPress={press('card')} />
      {panel && (
        <DetailPanel logo={logo} tool={dv.kind} kicker={kicker} title={dv.draftTitle} onClose={() => setPanel(false)} notes={<>{about}{notes}</>}
          footer={<CardAnswers card={null} captions={CAPTIONS} answers={answers} place="sheet" busy={false} kept={false} pressed={null} onPress={press('sheet')} />}>
          <ul className="m-0 list-none p-0">{rows.map((r, i) => <FrameLine key={i} row={r} whole />)}</ul>
        </DetailPanel>
      )}
    </div>
  )
}
