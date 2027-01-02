// One routine run, opened from its line in Last runs or from a link to it (#/routines/<id>/runs/<chatId>): what the run
// wrote (route 175), read-only, the files it saved, the approvals it drafted and the changes it made. The run's chat is the team's, so nobody
// types into it; "Ask about this" starts the person's own chat with the report as its quote. Run chats never show in
// Recent chats: they belong to the routine principal, and this is the one way in.
import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { agent } from '../agent'
import { AgentError } from '../agent/types'
import { NOT_FOUND } from '../../shared/contract/error-codes'
import { chartFileTitle } from '../../shared/chart-file'
import type { ActionCard, StoredMessage } from '../agent/types'
import type { TurnFile } from '../../shared/contract/runs'
import { Skeleton } from '@/components/ui/skeleton'
import { SheetTitle } from '@/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { fileFacts, fileIcon } from '@/lib/file-meta'
import { useChanged } from '../state/store-hooks'
import { useCtx, useUi } from '../state/store'
import { panelKindOf } from '../state/side-panel'
import { Button, Icon, IconButton } from '../ui'
import { DeletedFiles } from './chat/AnswerFiles'
import { AgentPart } from './chat/Parts'
import { kickerOf, kickerTone, whoseCard } from './chat/ask-card'
import type { Whose } from './chat/ask-card'
import { KICKER_TONE } from './chat/ask-look'
import { CardLogo } from './chat/card-logo'
import { ComposerAsksContext } from './chat/composer-asks'
import { downloadSaved } from './chat/FileChip'
import { arranged } from './chat/made-images'
import { OutputMedia, OutputWindow, opensLarge } from './chat/OutputMedia'
import { reportParts, reportQuote, withNewestPage } from './routine-run'
import { runChips, runMeta } from './routine-lines'
import type { RunRow } from './routine-lines'

interface Page { messages: StoredMessage[]; next: string | null; files: TurnFile[]; approvals: ActionCard[]; deletedRoutine?: { name: string } }

/**
 * The run's chat, newest page first and older pages on "Show earlier": undefined while the first page is read,
 * 'failed' when it couldn't be. Read again on Try again (`attempt`). A change on Approvals, Routines or the Library reads the
 * first page again, so a drafted approval's status and a deleted file stay live and a run that just ended shows its report; the older pages read so
 * far stay. `onMissing` (a stable function) hears of a run that isn't there to read, or isn't this person's.
 */
function useRunChat(routineId: string, chatId: string, attempt: number, onMissing?: (chatId: string) => void) {
  const [got, setGot] = useState<{ key: string; page: Page | 'failed' }>()
  const [older, setOlder] = useState<'loading' | 'failed' | null>(null)
  const changed = useChanged(['approvals', 'routines', 'library'])
  const key = `${routineId}|${chatId}|${attempt}`
  const shown = useRef<string>(undefined)
  // One read counts at a time: a change drops the one on its way, so an older answer never lands on a newer one.
  useEffect(() => {
    let live = true
    agent.routineRunChat(routineId, chatId).then(p => {
      if (!live) return
      shown.current = key
      const newest = { messages: p.messages, next: p.nextCursor }
      setGot(g => ({ key, page: { ...(g?.key === key && g.page !== 'failed' ? withNewestPage(g.page, newest, chatId) : newest), files: p.files, approvals: p.approvals ?? [], deletedRoutine: p.deletedRoutine } }))
    }, (e: unknown) => {
      console.warn('Inhouse: could not read the run.', e)
      // A run already on screen stays there.
      if (!live || shown.current === key) return
      setGot({ key, page: 'failed' })
      if (e instanceof AgentError && e.code === NOT_FOUND) onMissing?.(chatId)
    })
    return () => { live = false }
  }, [changed, routineId, chatId, key, onMissing])
  const page = got?.key === key ? got.page : undefined
  const more = () => {
    if (!page || page === 'failed' || page.next === null) return
    setOlder('loading')
    agent.routineRunChat(routineId, chatId, page.next).then(p => {
      setOlder(null)
      setGot(g => (g?.key === key && g.page !== 'failed' ? { key, page: { ...g.page, messages: [...g.page.messages, ...p.messages], next: p.nextCursor } } : g))
    }, (e: unknown) => { console.warn('Inhouse: could not read the earlier part of the run.', e); setOlder('failed') })
  }
  return { page, older, more }
}

/** The title of a chart this report drew, kept as a file; null for any other file. */
const chartOf = (f: TurnFile) => chartFileTitle(f.name, f.contentType)
const nameOf = (f: TurnFile) => chartOf(f) ?? f.name
/** A file's quiet line here: "Excel sheet, 3 sheets, 24 KB". */
const factsOf = (f: TurnFile) => chartOf(f) !== null ? 'Chart, from this report' : fileFacts(f.name, f.contentType, f.bytes, f.parts).join(', ')

/**
 * A saved file's row with its one button. Open shows a document in the preview column (`onPreview`, none on a phone) and a
 * picture or a video in the viewer; both have Download. A file neither shows has Download here instead.
 */
function RunFile({ file, open, tap, onPreview }: { file: TurnFile; open: boolean; tap?: string; onPreview?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [large, setLarge] = useState(false)
  const download = async () => { setBusy(true); try { await downloadSaved(file.fileId, file.name) } finally { setBusy(false) } }
  const isDocument = onPreview && panelKindOf(file) !== null
  return (
    <li data-run-file className="flex items-center gap-3.5 border-b border-divider py-2.25 last:border-b-0">
      <Icon name={chartOf(file) !== null ? 'monitoring' : fileIcon(file.name)} size={20} className="flex-none text-foreground-3" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-base font-strong">{nameOf(file)}</span>
        <span className="truncate text-note text-muted-foreground">{factsOf(file)}</span>
      </span>
      {isDocument ? <Button variant="outline" size="sm" className={tap} aria-pressed={open} aria-label={`Open ${nameOf(file)}`} onClick={onPreview}>Open</Button>
        : opensLarge(file) ? <Button variant="outline" size="sm" className={tap} aria-haspopup="dialog" aria-label={`Open ${nameOf(file)}`} onClick={() => setLarge(true)}>Open</Button>
          : <Button variant="outline" size="sm" className={tap} disabled={busy} aria-busy={busy || undefined} aria-label={`Download ${nameOf(file)}`} onClick={() => { void download() }}>Download</Button>}
      {large && <OutputWindow file={file} onClose={() => setLarge(false)} />}
    </li>
  )
}

/**
 * A drafted approval, or a change it made with nobody asked, as one compact row: its tool's mark, its title, and the tool with where the card got to, in the card's
 * own words and colour (`kickerOf`). The run is the team's, so a teammate's card says whose it is ("Waiting for Dana Kim").
 */
function RunCard({ card, whose, tap }: { card: ActionCard; whose: Whose; tap?: string }) {
  const go = useUi(s => s.go)
  return (
    <li data-run-approval className="flex items-center gap-2.5 border-b border-divider py-3 last:border-b-0">
      <CardLogo accountId={card.tool.accountId} className="mt-0.75 self-start" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-approval-run-title font-semibold tracking-card wrap-anywhere">{card.title}</span>
        <span className="mt-0.5 flex min-w-0 gap-1 text-approval-meta text-muted-foreground">
          <span className="flex-none font-medium text-foreground-2">{card.tool.label}</span>
          <span className={cn('min-w-0 truncate', KICKER_TONE[kickerTone(card)])} data-run-approval-kicker>{kickerOf(card, whose)}</span>
        </span>
      </span>
      <button type="button" onClick={() => go('approvals')}
        className={cn('-my-0.75 -mr-1.5 ml-1 flex h-6 flex-none items-center gap-px rounded-approval-open pr-1 pl-2 text-approval-meta font-medium text-foreground-2 transition-colors hover:bg-answer-tint', tap)}>
        Open in Approvals<Icon name="chevron_right" size={14} />
      </button>
    </li>
  )
}

/** The run's cards of one kind under their heading. Nothing for none. */
function RunCards({ id, title, note, cards, whose, tap }: { id: string; title: string; note: string; cards: ActionCard[]; whose: (a: ActionCard) => Whose; tap?: string }) {
  if (cards.length === 0) return null
  return (
    <section aria-labelledby={id} className="mt-7">
      <div className="flex items-baseline gap-3">
        <h3 id={id} className="flex-1 text-sm font-medium text-muted-foreground">{title}</h3>
        <span className="text-sm text-muted-foreground">{note}</span>
      </div>
      <ul className="m-0 mt-3 list-none p-0">
        {cards.map(a => <RunCard key={a.id} card={a} whose={whose(a)} tap={tap} />)}
      </ul>
    </section>
  )
}

/** The preview column's view of a file the chat's side panel can show; it loads with the first file previewed. */
const PanelView = lazy(() => import('./chat/panel/SidePanel').then(m => ({ default: m.PanelView })))

/** The sheet's preview column for a document the chat's side panel shows: the file large, with Download and Close. */
export function RunFilePreview({ file, onClose }: { file: TurnFile; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const download = async () => { setBusy(true); try { await downloadSaved(file.fileId, file.name) } finally { setBusy(false) } }
  return (
    <section aria-label={`Preview of ${nameOf(file)}`} data-run-preview className="flex min-w-0 flex-1 flex-col border-r border-divider bg-accent">
      <div className="flex h-14.5 flex-none items-center gap-2 border-b border-divider pr-3 pl-5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold">{nameOf(file)}</span>
          <span className="truncate text-xs text-muted-foreground">{factsOf(file)}</span>
        </span>
        <Button variant="outline" size="sm" disabled={busy} aria-busy={busy || undefined} onClick={() => { void download() }}>Download</Button>
        <IconButton icon="close" label="Close preview" tip={false} onClick={onClose} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        <Suspense fallback={null}><PanelView file={file} /></Suspense>
      </div>
    </section>
  )
}

export function RoutineRun({ routineId, name: listed, chatId, line, tap, preview, onPreview, onBack, onAsk, onSteps, onMissing, heading }: {
  routineId: string; chatId: string
  /** The routine's name; undefined for one the list doesn't hold (deleted), whose name comes with the run. */
  name?: string
  /** The run's line in Last runs; undefined while they load, or for a run older than they list. */
  line?: RunRow; tap?: string
  /** The file the preview column shows, and the call that opens (or, given null, closes) it; none on a phone. */
  preview?: TurnFile | null; onPreview?: (file: TurnFile | null) => void
  onBack: () => void; onAsk: (quote: string) => void; onSteps?: () => void; onMissing?: (chatId: string) => void
  heading: RefObject<HTMLHeadingElement | null>
}) {
  const [attempt, setAttempt] = useState(0)
  const { page, older, more } = useRunChat(routineId, chatId, attempt, onMissing)
  const deleted = page && page !== 'failed' ? page.deletedRoutine : undefined
  const name = listed ?? deleted?.name ?? 'Routine run'
  const parts = page && page !== 'failed' ? reportParts(page.messages) : []
  const quote = reportQuote(parts)
  const saved = page && page !== 'failed' ? page.files : []
  // The report's charts are the server's copies, not something the run saved: listed after its files, never counted with them.
  const own = saved.filter(f => chartOf(f) === null)
  const { results, drafts } = arranged(own, [])
  const files = results.flatMap(s => (s.state === 'saved' ? [s.file] : []))
  const listedFiles = [...files, ...saved.filter(f => chartOf(f) !== null && !f.deleted)]
  // The preview beside the report goes with its file.
  const previewGone = preview != null && saved.some(f => f.deleted && f.fileId === preview.fileId)
  useEffect(() => { if (previewGone) onPreview?.(null) }, [previewGone, onPreview])
  const approvals = page && page !== 'failed' ? page.approvals : []
  // A card the report draws in full (an ask part of the run's chat) isn't listed again as a row: it's answered there.
  const inReport = new Set(parts.flatMap(p => (p.part.type === 'ask' ? [p.part.actionId] : [])))
  const rows = approvals.filter(a => !inReport.has(a.id))
  const { data } = useCtx()
  const meId = agent.me()?.memberId
  const whose = (a: ActionCard) => whoseCard(a, meId, id => data.people.members.find(m => m.id === id)?.name)
  const drafted = approvals.filter(a => !a.unasked).length
  // A change that failed, or whose tool answered with an error, has its row and its words, never a count of what was made.
  const made = approvals.filter(a => a.unasked && !a.toolError && (a.state === 'approved' || a.state === 'sending' || a.state === 'sent')).length
  const chips = runChips(drafted, made, files.length)
  return (
    <>
      <Button variant="ghost" size="sm" onClick={onBack} className={cn('-ml-2.5 gap-1 px-2.5 text-muted-foreground', tap)}>
        <Icon name="arrow_back" size={16} />{listed ?? 'Routines'}
      </Button>
      <SheetTitle ref={heading} tabIndex={-1} className="mt-2 text-2xl leading-heading font-semibold tracking-heading outline-none">{name}</SheetTitle>
      {deleted && <p data-run-deleted className="mt-1.5 text-base text-foreground-3">This routine was deleted. Its past runs are kept.</p>}
      {line && <p data-run-meta className="mt-1.5 text-base text-foreground-3 tabular-nums">{runMeta(line)}</p>}
      {chips.length > 0 && (
        <div data-run-chips className="mt-3 flex flex-wrap gap-1.5">
          {chips.map((c, i) => <Badge key={c} variant="secondary" className={cn(i === 0 && drafted > 0 && 'bg-brand-tint text-brand-text')}>{c}</Badge>)}
        </div>
      )}

      {/* The report takes the placeholder's place as a new box: as one box, the chips that come with it would push it down. */}
      <div key={page === undefined ? 'loading' : 'read'} className="mt-5 border-t border-divider pt-5">
        {page === 'failed' ? (
          <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-foreground-3">
            {"Couldn't load this run."}
            <Button variant="ghost" size="sm" onClick={() => setAttempt(n => n + 1)}>Try again</Button>
          </div>
        ) : page === undefined ? (
          <div role="status" data-run-loading className="flex flex-col gap-2.5">
            <span className="sr-only">Loading the run</span>
            <Skeleton aria-hidden="true" className="h-4 w-4/5 animate-none rounded-sm" />
            <Skeleton aria-hidden="true" className="h-4 w-3/5 animate-none rounded-sm" />
            <Skeleton aria-hidden="true" className="h-4 w-2/3 animate-none rounded-sm" />
          </div>
        ) : (
          <>
            {page.next !== null && (
              <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-foreground-3">
                <Button variant="ghost" size="sm" disabled={older === 'loading'} onClick={more} className="-ml-2.5">Show earlier</Button>
                {older === 'failed' && "Couldn't load the earlier part."}
              </div>
            )}
            {parts.length === 0
              ? <p className="text-base text-foreground-3">This run didn't write a report.</p>
              : (
                <div data-run-report className="flex flex-col gap-4">
                  {/* No composer here: an open question the run asked is drawn as its card (composer-asks.ts). */}
                  <ComposerAsksContext.Provider value={false}>
                    {/* A step line opens route 33, which shows a run's steps only to whom the line names `trace` for. */}
                    {parts.map(p => p.part.type === 'workRow' && line?.trace === undefined
                      ? <p key={p.id} className="flex items-center gap-2 text-sm text-foreground-3"><Icon name="check" size={16} />{p.part.text}</p>
                      : <AgentPart key={p.id} id={p.id} part={p.part} trace={p.trace} chat={chatId} />)}
                  </ComposerAsksContext.Provider>
                </div>
              )}

            {listedFiles.length + drafts.length > 0 && (
              <section aria-labelledby="run-files" className="mt-7">
                <div className="flex items-baseline gap-3">
                  <h3 id="run-files" className="flex-1 text-sm font-medium text-muted-foreground">Saved Files</h3>
                  {/* The Library leaves drafts out (`pick` 0), so files that are all drafts aren't in it. */}
                  {listedFiles.some(f => f.pick !== 0) && <span className="text-sm text-muted-foreground">In Library</span>}
                </div>
                {listedFiles.length > 0 && (
                  <ul className="m-0 mt-2 list-none rounded-2xl bg-card px-4 py-1 shadow-card">
                    {listedFiles.map(f => (
                      <RunFile key={f.fileId} file={f} tap={tap} open={preview?.fileId === f.fileId}
                        onPreview={onPreview && (() => onPreview(preview?.fileId === f.fileId ? null : f))} />
                    ))}
                  </ul>
                )}
                {drafts.length > 0 && <div className="mt-3"><OutputMedia files={own} downloads draftsOnly /></div>}
              </section>
            )}
            <DeletedFiles files={saved} className={listedFiles.length + drafts.length > 0 ? 'mt-2.5' : 'mt-7'} />

            <RunCards id="run-approvals" title="Drafted Approvals" note="Nothing is sent until someone approves" cards={rows.filter(a => !a.unasked)} whose={whose} tap={tap} />
            <RunCards id="run-changes" title="Changes" note="Already allowed, so nobody was asked" cards={rows.filter(a => a.unasked)} whose={whose} tap={tap} />
          </>
        )}
      </div>

      {/* Steps and the note are held until the report's height is known, or they would jump as it lands. */}
      <div className="mt-6 flex flex-wrap gap-2">
        {quote && <Button size="lg" className={tap} onClick={() => onAsk(quote)}><Icon name="chat_bubble" size={17} />Ask about this</Button>}
        {page !== undefined && onSteps && <Button variant="outline" size="lg" className={tap} onClick={onSteps}>Steps<Icon name="chevron_right" size={16} /></Button>}
      </div>
      {page !== undefined && <p className="mt-3 text-sm text-pretty text-muted-foreground">Your team can read this run. Ask about this starts your own task.</p>}
    </>
  )
}
