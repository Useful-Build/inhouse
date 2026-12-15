// The check couldn't give today's cards. Stopped (it failed, didn't run, or read only part of the store): what happened,
// what's known, "Run the check now" and "View routine", beside the cards still open from the last full check. Paused
// (the store isn't connected, or the check is off): why, the way back, beside the questions that still work.
import type { ReactNode } from 'react'
import type { Problem } from '../../../agent/types'
import { bandOfCard } from '../../../state/today-scene'
import { LogoTile } from '../../../ui'
import { cn } from '@/lib/utils'
import { ToolLogos } from '../ToolLogos'
import { AskRow, BandTag, Eyebrow, Lead, SceneButton, SceneTitle, Slab, Tag, type TagTone } from './parts'

/** `tools`: the logos under the words; `dim`: tools it never got to. */
export interface StopRow { k: string; v: string; tone: 'warning' | 'success' | 'plain' | 'quiet'; tools?: readonly string[]; dim?: boolean }
export interface StopAction { label: string; go: () => void; busy?: boolean }

const ROW_TONE = { warning: 'text-warning-text', success: 'text-success', plain: 'text-foreground', quiet: 'text-muted-foreground' } as const
const BAND: Record<'now' | 'today' | 'week', { word: string; tone: TagTone }> = {
  now: { word: 'NOW', tone: 'destructive' }, today: { word: 'TODAY', tone: 'warning' }, week: { word: 'WEEK', tone: 'neutral' },
}

/** The status card on the left. */
export function StopCard({ scene, tag, area, title, sub, rows, main, second }: {
  scene: 'failed' | 'paused'; tag: string; area: string; title: string; sub: string; rows: StopRow[]; main: StopAction | null; second: StopAction | null
}) {
  return (
    <Slab label={title} data-scene-card={scene} className="px-6 pt-5.5 pb-5">
      <div className="flex items-center gap-3">
        <Tag tone="warning">{tag}</Tag>
        <span className="flex-1 text-sm font-medium text-foreground-3">{area}</span>
      </div>
      <SceneTitle className="mt-3.5">{title}</SceneTitle>
      <Lead className="mt-1.5">{sub}</Lead>
      <dl className="m-0 mt-4 border-t border-border">
        {rows.map(r => (
          <div key={r.k} data-stop-row={r.k} className="flex min-h-12 items-start gap-3 border-b border-border py-3 text-scene-row">
            <dt className="w-33 flex-none text-foreground-3">{r.k}</dt>
            <dd className="m-0 min-w-0 flex-1">
              <span className={cn('block font-medium tabular-nums', ROW_TONE[r.tone])}>{r.v}</span>
              {r.tools && r.tools.length > 0 && <span aria-hidden="true" data-stop-logos className={cn('mt-1.75 flex gap-1.25', r.dim && 'opacity-50')}>{r.tools.map(t => <LogoTile key={t} k={t} size="sm" />)}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {(main || second) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {main && <SceneButton tone="primary" busy={main.busy} onClick={main.go}>{main.label}</SceneButton>}
          {second && <SceneButton tone="outline" onClick={second.go}>{second.label}</SceneButton>}
        </div>
      )}
    </Slab>
  )
}

/** The right column: a caps title, an optional note beside it (how many, or how old), the rows, and a line under them. */
export function KeepList({ title, when, note, children }: { title: string; when: string | null; note: string; children: ReactNode }) {
  return (
    <Slab label={title.charAt(0) + title.slice(1).toLowerCase()} data-keep className="px-4.5 pt-4.5 pb-3.5">
      <div className="flex items-center gap-3 px-1">
        <Eyebrow>{title}</Eyebrow>
        {when && <span className="text-note text-muted-foreground">{when}</span>}
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">{children}</div>
      <p className="m-0 mx-1 mt-2.5 text-note text-muted-foreground">{note}</p>
    </Slab>
  )
}

/** A card still open from the last full check: its band, title and tools; a click asks where it stands now. */
export function OpenCardRow({ p, question, onAsk }: { p: Problem; question: string; onAsk: (question: string) => void }) {
  const band = BAND[bandOfCard(p)]
  return (
    <AskRow question={question} onAsk={onAsk}>
      <BandTag tone={band.tone}>{band.word}</BandTag>
      <span className="ellipsis min-w-0 flex-1 font-medium">{p.title}</span>
      <ToolLogos tools={p.logos} />
    </AskRow>
  )
}

/** A question another tool still answers, with that tool's logo. */
export function ToolQuestionRow({ tool, question, onAsk }: { tool: string; question: string; onAsk: (question: string) => void }) {
  return (
    <AskRow question={question} onAsk={onAsk}>
      <LogoTile k={tool} size="sm" />
      <span className="ellipsis min-w-0 flex-1 font-medium">{question}</span>
    </AskRow>
  )
}

/** The two columns; the status card alone, narrower and centred, when there's nothing to put beside it. */
export function StopLayout({ card, side }: { card: ReactNode; side: ReactNode | null }) {
  if (!side) return <div className="mx-auto max-w-140">{card}</div>
  return (
    <div className="grid grid-cols-1 items-start gap-5 @3xl:grid-cols-scene-stop">
      {card}
      <div className="flex flex-col gap-3">{side}</div>
    </div>
  )
}
