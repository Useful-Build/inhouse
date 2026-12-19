// An action the agent proposed, as its card (Stage 1 M2-H, N15, N18): in a chat (the `ask` part) and on Approvals. It
// shows the server's words, offers only what `can` allows, and reads the card again when an `action.updated` names it
// or while it settles (an approval going out: with backoff, through failed reads, until it settles). The buttons send the rev the card was read at; a refusal says why, a conflict shows
// the card as it is now, and a refusal with no card in it reads the card again.
// Stage 1 M3-U (N33, N25): a batch shows its first lines, its totals and "See all" (the full list in a sheet that loads
// with its first opening), and its answer covers exactly the items and totals on screen when the press began. A waiting
// batch reads itself every few seconds, since items joining it keep its rev (no `action.updated`). An admins card says
// whom it waits for, and its asker may withdraw it.
// Stage 1 M4-U2b (N46; mockup set 2, screen 4A): a write on a tool nobody has reviewed says so in one sentence and lists every
// argument the tool will receive as a name and its value, in full (unreviewed.ts). Nothing from the tool's own words is on it.
// S-39: a long value is folded behind "Show all" (its whole text stays on the card, only its height is clamped), and a card
// whose values hold a joiner character says so in a note: the card holds exactly what is sent.
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import { agent } from '../../agent'
import type { ActionCard } from '../../agent/types'
import type { KeyboardEvent, MouseEvent } from 'react'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import { useUi } from '../../state/store'
import { cn } from '@/lib/utils'
import { Button, Icon, IconTile } from '../../ui'
import {
  alwaysCoversOf, alwaysLabel, answeredToast, batchApprovedToast, buttonsOf, coversOf, isTable, itemsText, moreArrivedText, moreItemsText, outcomeOf, previewRows,
  OPEN_STATES, refusalOf, riskLine, settleDelayMs, settling, showsFullList, subtitleOf, tableTotal,
} from './ask-card'
import type { CardButton, Whose } from './ask-card'
import { hasSettledDetails } from './ask-card'
import { readAsks } from '../../shell/asks-count'
import { openActions } from '../approvals/open-questions'
import { rememberTrigger } from '../../ui/dialogs'
import { fmtCount } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { goRoutine } from '../routine-route'
import { fromRoutineWords } from '../routine-lines'
import type { BatchSheetProps } from './BatchSheet'
import type { CardSheetProps } from './CardSheet'
import { ItemRowView, RowLine } from './ItemRow'
import { cardTitle, detailRows } from './item-detail'
import { allArgsLabel, argRows, ARGS_SHOWN, folds, hasJoiners, isUnreviewed, JOINER_NOTE, shortLabels, unreviewedText } from './unreviewed'
import type { ArgRow } from './unreviewed'
import { ACTION_CARD, ACTION_CARD_LOADING, CARD_MORE, CARD_ROWS } from './ask-look'
import { actionRead, lastCard, noteAction, notePress } from './card-fold'
import { approveForLevel, levelChangedText, levelFailedText, levelPendingToast, levelSetToast, setLevelAfter, settledForLevel } from './allow-tool'
import type { LevelTool } from './allow-tool'

/** How often a waiting batch reads itself: items joining it keep its rev, so no `action.updated` names them. */
export const BATCH_REFRESH_MS = 5000

// The full list loads with its first opening, outside Today's first load (scripts/check-bundle.mjs). A module Vite's
// preload-error handling left undefined never settles, so the fallback (nothing) stays until the reload.
const BatchSheet = lazy(async () => {
  const m = await import('./BatchSheet')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.BatchSheet }
})

const CardSheet = lazy(async () => {
  const m = await import('./CardSheet')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.CardSheet }
})

/**
 * S-39: one argument's value. A long one (`folds`) is clamped to six lines with "Show all" under it, which shows the rest in
 * place; the whole text is on the card either way (only its height is clamped), so nothing is cut. The button stays, as
 * "Show less" (`aria-expanded` says which), so focus never drops to the page.
 */
function ArgValue({ row }: { row: ArgRow }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const text = cn('whitespace-pre-wrap text-foreground wrap-anywhere', row.rawValue && 'font-mono text-xs leading-5')
  if (!folds(row.value)) return <span className={cn('min-w-0 grow basis-48', text)} data-arg-value>{row.value}</span>
  return (
    <div className="min-w-0 grow basis-48">
      <span id={id} className={cn('block', text, !open && 'line-clamp-6')} data-arg-value data-arg-folded={open ? undefined : ''}>{row.value}</span>
      <Button variant="link" size="sm" className="h-auto px-0 pt-1 text-brand-text" aria-expanded={open} aria-controls={id}
        aria-label={`${open ? 'Show less' : 'Show all'} of ${row.label}`} onClick={() => setOpen(o => !o)} data-arg-show-all>
        {open ? 'Show less' : 'Show all'}
      </Button>
    </div>
  )
}

/**
 * Every argument as a row. On the card (`limit` set) only the first `limit` show, each by its plain field name, and the rest
 * wait behind the card's "Show N more". In the side panel (no `limit`) every row shows by its full name, the first
 * `ARGS_SHOWN` at first when there are more, with "Show all <n> details" under them. The button stays (as "Show fewer
 * details") so focus never drops to the page.
 */
function ArgList({ rows, limit }: { rows: ArgRow[]; limit?: number }) {
  const id = useId()
  const [all, setAll] = useState(false)
  const compact = limit !== undefined
  const long = !compact && rows.length > ARGS_SHOWN
  const shown = compact ? rows.slice(0, limit) : all || !long ? rows : rows.slice(0, ARGS_SHOWN)
  const labels = compact ? shortLabels(rows) : rows.map(r => r.label)
  return (
    <>
      <ul id={id} className="m-0 mx-4.5 list-none border-t border-divider p-0 text-sm" data-card-rows data-card-args>
        {shown.map((r, i) => (
          <li key={`${i}|${r.label}`} className="flex flex-wrap gap-x-4 gap-y-0.5 border-b border-divider py-2.5" data-arg>
            <span className={cn('shrink-0 basis-36 text-muted-foreground wrap-anywhere', r.rawLabel && labels[i] === r.label && 'font-mono text-xs leading-5')} data-arg-label>{labels[i]}</span>
            <ArgValue row={r} />
          </li>
        ))}
      </ul>
      {long && (
        <Button variant="link" size="sm" className="mx-4.5 h-auto px-0 pt-2 text-brand-text" aria-expanded={all} aria-controls={id}
          onClick={() => setAll(a => !a)} data-args-show-all>
          {allArgsLabel(fmtCount(rows.length, display()), all)}
        </Button>
      )}
    </>
  )
}

/** What a single card asks, as rows: its arguments (or lines), then the store's facts. `limit` caps the rows (the card); none shows all (the panel). */
function singleRows(card: ActionCard, args: ArgRow[] | null): { main: ArgRow[] | string[]; facts: ReturnType<typeof detailRows> } {
  return { main: args ?? card.lines, facts: !card.batch && card.detail ? detailRows(card.detail) : [] }
}
const singleCount = (card: ActionCard, args: ArgRow[] | null): number => { const r = singleRows(card, args); return r.main.length + r.facts.length }

/** A single card's panel under its title: its sentence, every row, and their notes. */
function SheetDetails({ card, unreviewed, args }: { card: ActionCard; unreviewed: boolean; args: ArgRow[] | null }) {
  return (
    <>
      {card.says && <p className="m-0 mx-5 mt-3 text-sm text-pretty text-foreground wrap-anywhere">{card.says}</p>}
      {unreviewed && <p className="m-0 mx-5 mt-3 mb-2.5 text-sm text-pretty text-muted-foreground">{unreviewedText(card)}</p>}
      <SingleRows card={card} args={args} />
      {unreviewed && hasJoiners(card.lines) && <p className="m-0 mx-5 mt-2.5 text-sm text-pretty text-muted-foreground">{JOINER_NOTE}</p>}
      {card.detail?.note && <p className="m-0 mx-5 mt-2 text-sm text-muted-foreground">{card.detail.note}</p>}
    </>
  )
}

/** A settled card's panel offers no answer: it has no buttons. */
const NO_ANSWER = () => { throw new Error('Inhouse: a settled card has no answer to send.') }
const NO_PRESS = () => ({})

/**
 * A settled single approval folded into its turn's steps (CardSteps.tsx): what it asked to do stays a click away, in the
 * card's own panel, with nothing to press. Null when the card has nothing past its title (or is a batch: See all).
 */
export function SettledCardDetails({ card, className }: { card: ActionCard; className?: string }) {
  const [open, setOpen] = useState(false)
  const unreviewed = isUnreviewed(card)
  const args = unreviewed ? argRows(card.lines) : null
  if (!hasSettledDetails(card)) return null
  return (
    <>
      <Button variant="link" size="sm" className={className} aria-haspopup="dialog" aria-label={`Show details: ${cardTitle(card)}`}
        onClick={e => { rememberTrigger(e.currentTarget); setOpen(true) }}>
        Show details
      </Button>
      {open && (
        <Suspense fallback={null}>
          <CardSheet card={card} whose={null} busy={false} refusal={null} onClose={() => setOpen(false)} onAnswer={NO_ANSWER} buttons={[]} always={null} pressStart={NO_PRESS}>
            <SheetDetails card={card} unreviewed={unreviewed} args={args} />
          </CardSheet>
        </Suspense>
      )}
    </>
  )
}

/** How many facts and rows show under `limit`: the store's facts first (they say which order, who and what), then the rest. */
function singleTake(card: ActionCard, args: ArgRow[] | null, limit?: number): { takeFacts: number; takeMain: number } {
  const { main, facts } = singleRows(card, args)
  const takeFacts = limit === undefined ? facts.length : Math.min(facts.length, limit)
  const takeMain = limit === undefined ? main.length : Math.min(main.length, limit - takeFacts)
  return { takeFacts, takeMain }
}

function SingleRows({ card, args, limit }: { card: ActionCard; args: ArgRow[] | null; limit?: number }) {
  const { facts } = singleRows(card, args)
  const { takeFacts, takeMain } = singleTake(card, args, limit)
  return (
    <>
      {takeFacts > 0 && (
        <ul className="m-0 mx-4.5 list-none border-t border-divider p-0" data-card-detail>
          {facts.slice(0, takeFacts).map((v, i) => <RowLine key={i} view={v} />)}
        </ul>
      )}
      {args !== null ? (takeMain > 0 && <ArgList rows={args} limit={limit === undefined ? undefined : takeMain} />)
        : takeMain > 0 && (
          <ul className="m-0 mx-4.5 list-none border-t border-divider p-0 text-sm text-foreground-2" data-card-rows>
            {card.lines.slice(0, takeMain).map((l, i) => <li key={`${i}|${l}`} className="border-b border-divider py-2.25 leading-prose wrap-anywhere">{l}</li>)}
          </ul>
        )}
    </>
  )
}

/** Under a card that says its call in plain sentences: how many inputs wait behind Show more. */
const inputsText = (n: number): string => `${fmtCount(n, display())} ${n === 1 ? 'input' : 'inputs'}`

const GONE_KICKER = 'No longer there'
const GONE_ICON = 'info'
const GONE_TEXT = "This isn't there any more."

/** A card as read, and when (on the browser's clock). */
interface Read { card: ActionCard; at: number }

const ICON: Record<ActionCard['state'], string> = {
  waiting: 'front_hand', approved: 'schedule', sending: 'schedule_send', sent: 'check_circle', failed: 'error', needs_check: 'info',
  undone: 'undo', denied: 'block', withdrawn: 'block', expired: 'hourglass_empty',
}

/**
 * The row of a card's buttons, and the failure that stands in their place (a row of one line and one button of the same
 * size, at least a button high), so the card keeps its height when one gives way to the other.
 */
export const CARD_ACTIONS_ROW = 'flex min-h-11.5 flex-wrap gap-2 px-4.5 pt-3.5'
/** A batch whose unclear items are settled one at a time, in its full list ("Check each change"). */
const checksEach = (card: ActionCard) => !!card.batch && card.state === NEEDS_CHECK && card.can.resolve
/** A card with something to press: its buttons, or Check each change. */
const pressable = (card: ActionCard) => buttonsOf(card).length > 0 || checksEach(card)

// Every card the chat's card reads: kept for the tab, and told to the thread.
/** A card answered here, before the server's word: nothing more to press. */
const ANSWERED: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }

/**
 * The chat's `ask` part.
 */
export function AskPart({ actionId }: { actionId: string }) {
  // Keyed by the action: another card is another card (View as switches the chat's part from the Admin's card to the Member's).
  // Every card it reads tells the thread's store (card-fold.ts), which folds it into the turn's steps once it settles. A
  // card read since the thread mounted (the chat's page carried it, the thread read it) is the card as read; the thread's
  // read of it, while out, is its read (no second request); any other card the store knows (the chat opened again, a far
  // row back in view) draws as it was at once and reads itself again.
  const thread = actionRead(actionId)
  const last = lastCard(actionId)
  return (
    <AskCard key={actionId} actionId={actionId} onChange={noteAction} seen={last && { card: last, at: 0 }}
      initial={thread instanceof Promise ? undefined : thread} reading={thread instanceof Promise ? thread : undefined} />
  )
}

/**
 * `actionId` names the card; `initial` is the card when the caller has already read it (Approvals' list). `seen` is the
 * card as last read in this tab, and when: drawn at once, never trusted (it may have been decided anywhere since), so it
 * is read again on every mount and its buttons wait for that read. `reading` is a read of the card already out, taken as
 * its first read. `onChange`
 * hears every newer card (an answer, a re-read). `onOpenChat` adds an Open link for a card whose chat this person may
 * open (`chatId` is set). `whose` is the asker's name when the card isn't the viewer's own (ask-card.ts `whoseCard`).
 */
export function AskCard({ actionId, initial, seen, reading, onChange, onOpenChat, whose = null, className }: {
  actionId: string; initial?: ActionCard; seen?: Read; reading?: Promise<ActionCard>; onChange?: (card: ActionCard) => void; onOpenChat?: (chatId: string) => void; whose?: Whose; className?: string
}) {
  const [read, setRead] = useState<Read | null>(() => (initial ? { card: initial, at: Date.now() } : seen ? { card: seen.card, at: seen.at } : null))
  // The card it starts from (the caller's, or the one this tab read last).
  const first = initial ?? seen?.card
  // Its first read, decided at mount: none for a card the caller read; the thread's read while it is out; else its own.
  const firstRead = useRef<Promise<ActionCard> | 'own' | null>(initial !== undefined ? null : reading ?? 'own')
  // Drawn from `seen` and not read since: its buttons are drawn (the card keeps its size) but send nothing until a read
  // says what the card is now, so a press can't act on a card decided while this one wasn't shown. Only a card with
  // something to press waits: one with nothing (failed, expired, a sent batch) has nothing a stale picture could send.
  const [unread, setUnread] = useState(initial === undefined && seen !== undefined && pressable(seen.card))
  const unreadRef = useRef(unread)
  // A first read that failed: said in place of the loading line, or of the buttons of a card drawn from `seen`.
  const [failed, setFailed] = useState<string | null>(null)
  // The card is gone on the server (a read answered not found): no button is offered any more.
  const [gone, setGone] = useState(false)
  // Bumped after each settling read, whether it worked or not, so the next one is always scheduled.
  const [settleReads, setSettleReads] = useState(0)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Set at once on a press (state lags a render), so a double click can't send twice.
  const pressing = useRef(false)
  // The card on screen when a press began on a button (pointer down, or Space or Enter down), bound to that button: a
  // batch whose count grew before the click lands still answers for what its button said then. A press that ends without
  // a click on it (dragged off, cancelled, focus gone) leaves nothing behind for a later press.
  const pressedOn = useRef<{ key: string; card: ActionCard } | null>(null)
  // The full list is open, with the card as it was when it opened: its answer covers that card's items and totals.
  const [sheet, setSheet] = useState<ActionCard | null>(null)
  // The most items seen on this batch while it waited (its reads, the full list's pages), and how many the answer left
  // for their own card.
  const tipSeen = useRef(first?.batch?.itemCount ?? 0)
  const [leftOver, setLeftOver] = useState(0)
  const showToast = useUi(s => s.showToast)
  const dismissToast = useUi(s => s.dismissToast)
  const titleId = useId()
  const alwaysId = useId()
  // The newest rev seen, so an older answer arriving late never replaces a newer card.
  const rev = useRef(first?.rev ?? 0)
  // An answer's guess is on screen until its press settles: a read at the guess's own rev left before the press reached
  // the server (a batch's poll, a live notice), so it holds the card pressed and would put its buttons back.
  const guessing = useRef(false)
  const tries = useRef(0)
  // Bumped by every notice that this card may have changed (an `action.updated` for it, Approvals changed): a read that
  // left before the newest one may answer the card from before that change.
  const heard = useRef(0)
  const onChangeRef = useRef(onChange)
  useEffect(() => { onChangeRef.current = onChange })

  const state = useRef<ActionCard['state'] | null>(first?.state ?? null)
  // `fresh` is false for a read that left before a change was heard: drawn (it is still newer than what shows), but it
  // doesn't let held buttons send or clear a failure.
  const take = useCallback((card: ActionCard, fresh = true) => {
    if (card.rev < rev.current || (guessing.current && card.rev === rev.current)) return
    rev.current = card.rev
    // A card that moved by itself (to "Needs a check", back to waiting, settled) changes what waits on this person.
    if (state.current !== null && state.current !== card.state) void readAsks()
    state.current = card.state
    if (card.state === 'waiting' && card.batch) tipSeen.current = Math.max(tipSeen.current, card.batch.itemCount)
    setRead({ card, at: Date.now() })
    if (fresh) {
      setFailed(null)
      unreadRef.current = false
      setUnread(false)
    }
    onChangeRef.current?.(card)
  }, [])

  const settle = useCallback(function settleRead(out: Promise<ActionCard>): Promise<void> {
    const at = heard.current
    return out.then(card => {
      const fresh = heard.current === at
      take(card, fresh)
      // A change was heard while this read was out, so it may be the card from before it: held buttons read again.
      if (!fresh && unreadRef.current) return settleRead(agent.action(actionId))
    }, (e: unknown) => {
      // A first read that failed says so (with Try again), a card drawn from `seen` too: its buttons stay held, as it may
      // be decided already. A card read here stays; gone, it offers nothing more.
      if (e instanceof AgentError && e.code === NOT_FOUND && rev.current !== 0) setGone(true)
      else if (rev.current === 0 || unreadRef.current) setFailed(refusalOf(e).text)
      else console.warn('Inhouse: could not read the action again.', e)
    })
  }, [actionId, take])
  const load = useCallback((): Promise<void> => settle(agent.action(actionId)), [actionId, settle])

  useEffect(() => {
    const out = firstRead.current
    if (out === null) return
    void (out === 'own' ? load() : settle(out))
  }, [load, settle])
  // An `action.updated` for this card, newer than what is on screen: read it again.
  useEffect(() => agent.onActionUpdated(u => {
    if (u.actionId !== actionId || u.rev <= rev.current) return
    heard.current++
    void load()
  }), [actionId, load])
  // A live notice that Approvals changed (answered in another tab or by an Admin, no run of it followed here): a card that
  // can still move checks the open cards' shared read (one for every card on the page) and reads itself again only when
  // its revision there moved, or it left that list; a settled one can't change, so it reads nothing.
  useEffect(() => agent.onApprovalsChanged(() => {
    heard.current++
    if (state.current === null || !OPEN_STATES.includes(state.current)) return
    openActions().then(list => {
      const seen = list.find(a => a.id === actionId)
      if (seen === undefined || seen.rev > rev.current) void load()
    }, (e: unknown) => console.warn('Inhouse: could not read the open actions again.', e))
  }), [actionId, load])

  const card = read?.card ?? null
  // "Always allow this tool" was pressed: the tool's level, set once this use has settled (`now`, the card's state).
  // `key` is its toast's: that toast stays until the level is set (the set toast takes its place) or can't be.
  const pendingLevel = useRef<{ accountId: string; tool: LevelTool; key: string } | null>(null)
  const levelOnceSettled = useCallback((now: ActionCard['state'] | null) => {
    const pending = pendingLevel.current
    if (pending === null || now === null || !settledForLevel(now)) return
    pendingLevel.current = null
    const { accountId, tool, key } = pending
    // Taken back in another tab still open from before approvals stopped holding: the level still goes on.
    const undone = now === 'undone'
    setLevelAfter(accountId, tool).then(
      r => { if (r === 'set') showToast(levelSetToast(tool.name, undone), { icon: 'check', key }); else { dismissToast(key); setRefusal(levelChangedText(tool.name)) } },
      (e: unknown) => { console.warn("Inhouse: the tool's level was not set.", e); dismissToast(key); setRefusal(levelFailedText(tool.name)) },
    )
  }, [showToast, dismissToast])
  // Leaving the card before its use settled: the level won't be set, so "Keep this page open" no longer holds.
  useEffect(() => () => { if (pendingLevel.current) dismissToast(pendingLevel.current.key) }, [dismissToast])
  useEffect(() => { levelOnceSettled(card?.state ?? null) }, [card, levelOnceSettled])
  // An approved card goes out at once: while it does, it is read again until it settles, with backoff (ask-card.ts
  // `settleDelayMs`), never giving up, and on through a read that failed. Not while a press is out: the card on screen
  // is then its guess, and a read answered before the press's would put back the card it pressed (its buttons held).
  useEffect(() => {
    if (!card || !settling(card) || gone || busy) { tries.current = 0; return }
    const t = setTimeout(() => { tries.current++; void load().finally(() => setSettleReads(n => n + 1)) }, settleDelayMs(tries.current))
    return () => clearTimeout(t)
  }, [card, load, gone, busy, settleReads])

  // A waiting batch reads itself every few seconds while the page shows (its count and totals grow as items join).
  const growing = !!card && card.state === 'waiting' && !!card.batch && !gone
  const [polls, setPolls] = useState(0)
  useEffect(() => {
    if (!growing) return
    const t = setTimeout(() => {
      const next = () => setPolls(n => n + 1)
      if (document.visibilityState === 'visible') void load().finally(next)
      else next()
    }, BATCH_REFRESH_MS)
    return () => clearTimeout(t)
  }, [growing, load, polls])

  if (!card) {
    return (
      <div className={cn(ACTION_CARD, ACTION_CARD_LOADING, className)} data-action-card="loading" role="status">
        <span className="min-w-0 flex-1">{failed ?? 'Loading the action.'}</span>
        {failed !== null && <Button variant="outline" size="sm" onClick={() => { setFailed(null); void load() }}>Try again</Button>}
      </div>
    )
  }

  /**
   * Sends one press. `shown` is the card whose words were on screen when it began: its rev, and for a batch the items and
   * totals the answer covers (never a newer read's). `item` settles one item of a batch (the full list's).
   */
  const send = (b: CardButton, shown: ActionCard, item?: number) => {
    if (pressing.current) return
    pressing.current = true
    setBusy(true)
    setRefusal(null)
    const covers = coversOf(shown)
    const sent = b.kind === 'level' ? approveForLevel(shown)
      : b.kind === 'answer' ? agent.answerAction(shown.id, shown.rev, b.choice, covers)
        : b.kind === 'withdraw' ? agent.withdrawAction(shown.id, shown.rev)
          : agent.resolveAction(shown.id, shown.rev, b.outcome, item)
    const before = state.current
    // An answer shows on the click's frame: the card as the server will have it (going out, or "You said no"), and the
    // thread's line moves on, before the server's word. Its card replaces the guess; a refusal puts back the card pressed.
    const guess = b.kind === 'level' || b.kind === 'answer' ? (b.kind === 'answer' && b.choice === 'deny' ? 'denied' : 'approved') : null
    if (guess !== null) {
      guessing.current = true
      setRead(r => ({ card: { ...shown, state: guess, can: ANSWERED }, at: r?.at ?? 0 }))
      notePress(shown.id, guess)
      // The pressed button goes with the guess: the keyboard stays on the card (its heading), not dropped on the page,
      // so a refusal that brings the buttons back finds the person where they were. An open panel keeps its own.
      if (!sheet) headingRef.current?.focus()
    }
    sent.then(next => {
      guessing.current = false
      take(next)
      notePress(shown.id, null)
      if (b.kind === 'answer' && covers) setLeftOver(Math.max(0, tipSeen.current - covers.upTo))
      // The pressed button is gone with the old state: keep the keyboard on the card (the list stays open for an item).
      // From the list (#581): it gives focus to the heading as it closes, not back to "See all".
      if (item === undefined) {
        if (sheet) { rememberTrigger(headingRef.current); setSheet(null) } else headingRef.current?.focus()
      }
      // The sidebar's badge counts what waits on this person: read it again (once: `take` already did if the state moved).
      if (state.current === before) void readAsks()
      // "Always allow this tool": the level waits for this use to settle (allow-tool.ts says why).
      if (b.kind === 'level') {
        pendingLevel.current = { accountId: shown.tool.accountId, tool: shown.levelTool!, key: `level:${shown.id}` }
        showToast(levelPendingToast(shown.levelTool!.name), { icon: 'check', tier: 'stays', key: pendingLevel.current.key })
        // A read may have shown this use settled before its answer came (the answer, older, was dropped): no newer card
        // would come to set the level, so it is set now.
        levelOnceSettled(state.current)
        return
      }
      const words = b.kind === 'answer' && b.choice === 'approve' && covers && shown.batch ? batchApprovedToast(shown.batch, covers.upTo)
        : answeredToast(b.kind === 'answer' ? b.choice : b.kind === 'withdraw' ? 'withdraw' : b.outcome, { shown, answered: next })
      showToast(words, { icon: 'check' })
    }, (e: unknown) => {
      const r = refusalOf(e)
      guessing.current = false
      if (guess !== null) {
        setRead(r => ({ card: shown, at: r?.at ?? 0 }))
        notePress(shown.id, null)
      }
      setRefusal(r.text)
      // The card as it is now: from the conflict, else read again (the buttons follow the server's card). A conflict means
      // someone or something moved the card first, so the badge reads again (once: `take` already did if the state moved).
      if (r.current) take(r.current)
      else void load()
      // An open list starts again from the card as it is now, so its next answer names what it then shows.
      if (r.current) setSheet(s => (s ? r.current : s))
      if (e instanceof AgentError && e.code === 'conflict' && state.current === before) void readAsks()
    }).finally(() => { pressing.current = false; setBusy(false) })
  }
  /** The card the press on button `key` began on (else the card now), taken once. */
  const shownFor = (key: string): ActionCard => {
    const p = pressedOn.current
    pressedOn.current = null
    return p && p.key === key ? p.card : card
  }
  const press = (b: CardButton) => send(b, shownFor(b.key))
  /**
   * A button's press handlers: where its press begins (pointer down, or Space or Enter down). The press lives until the
   * click that takes it (on a touch screen that click can come well after the release), the next press begins, or the
   * press is cancelled or focus leaves the button; a press on another button never takes it (`shownFor`'s key check).
   */
  const pressStart = (key: string) => {
    const end = () => { if (pressedOn.current?.key === key) pressedOn.current = null }
    return {
      onPointerDown: () => { pressedOn.current = { key, card } },
      onKeyDown: (e: KeyboardEvent) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) pressedOn.current = { key, card } },
      onPointerCancel: end, onBlur: end,
    }
  }

  const buttons = gone ? [] : buttonsOf(card)
  // A press is out, or the card is drawn from `seen` and not read yet: its buttons wait.
  const held = busy || unread
  // Stage 2 A4 (design 4B): what Always allow covers, one line above the buttons; the button stays short.
  const always = alwaysCoversOf(card, buttons)
  // A card gone from the server (not found on a read) no longer says where it was: it may have gone out or not.
  const outcome = gone ? GONE_TEXT : outcomeOf(card, whose)
  const waitingLapse = card.state === 'waiting' && card.lapsed
  const batch = card.batch
  const fullList = !gone && showsFullList(card)
  const sheetProps: BatchSheetProps | null = sheet && sheet.batch ? {
    card, opened: sheet, whose, busy, unread, refusal,
    onClose: () => setSheet(null),
    onSawTip: n => { tipSeen.current = Math.max(tipSeen.current, n) },
    onAnswer: b => send(b, sheet),
    onResolve: (outcome, n) => send({ kind: 'resolve', outcome, label: '', primary: false, key: 'item' }, card, n),
  } : null
  const cardSheetProps: Omit<CardSheetProps, 'children'> | null = sheet && !sheet.batch ? {
    card, whose, busy, unread, refusal, onClose: () => setSheet(null), onAnswer: press, buttons, always, pressStart,
  } : null
  const sub = gone ? { text: GONE_KICKER, warn: false } : subtitleOf(card, whose)
  const title = cardTitle(card)
  // A write on an unreviewed tool says why it asks in its own sentence; the generic risk line adds nothing then.
  const unreviewed = !gone && isUnreviewed(card)
  const args = unreviewed ? argRows(card.lines) : null
  const risk = gone || unreviewed ? null : riskLine(card)
  const table = !!batch && isTable(batch)
  const rows = batch ? batch.firstRows.slice(0, previewRows(batch)) : []
  const more = batch ? batch.itemCount - rows.length : 0
  // A card that says its call in plain sentences (a connected tool's, `says`) keeps every input behind Show more.
  const rowCap = card.says ? 0 : CARD_ROWS
  const singleHidden = batch ? 0 : Math.max(0, singleCount(card, args) - rowCap)
  // The joiner note is on the card only when a row it shows holds a joiner (the rest is in the panel, which notes it for all).
  const cardTake = singleTake(card, args, rowCap).takeMain
  const cardJoiners = unreviewed && hasJoiners(args !== null ? args.slice(0, cardTake).flatMap(r => [r.label, r.value]) : card.lines.slice(0, cardTake))
  const openSingle = (e: MouseEvent<HTMLButtonElement>) => { rememberTrigger(e.currentTarget); setSheet(card) }
  const count = batch ? itemsText(batch) : ''
  // The list loads with its first opening: its trigger is remembered now, so focus comes back to it on close (#581).
  const openSheet = (e: MouseEvent<HTMLButtonElement>) => { rememberTrigger(e.currentTarget); setSheet(shownFor('see-all')) }
  return (
    <div role="group" aria-labelledby={titleId} data-action-card={gone ? 'gone' : card.state} data-action-id={card.id}
      className={cn(ACTION_CARD, className)}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4.5 pt-4 pb-3">
        <IconTile icon={gone ? GONE_ICON : ICON[card.state]} size="md" tone="fill" iconSize={18} />
        <div className="min-w-0 flex-1 basis-40">
          <h3 id={titleId} ref={headingRef} tabIndex={-1} className="m-0 text-md leading-card font-strong tracking-card wrap-anywhere outline-none">{title}</h3>
          <p className={cn('m-0 mt-0.5 text-sm wrap-anywhere', sub.warn ? 'font-medium text-warning-text' : 'text-muted-foreground')} data-card-subtitle>{sub.text}</p>
          {/* A routine drafted it: the line opens that run's report (or the routine, for a run this person can't read). */}
          {card.routineRun && (
            <button type="button" data-card-routine onClick={() => goRoutine(card.routineRun!.routineId, card.routineRun!.runChatId ?? null)}
              className="mt-1 flex items-center gap-1 text-left text-sm text-foreground-3 underline-offset-2 hover:text-foreground hover:underline">
              <Icon name="event_repeat" size={15} className="flex-none" />{fromRoutineWords(card.routineRun, nowOf())}
            </button>
          )}
        </div>
        {table && batch && <p className="m-0 pt-0.5 text-sm text-foreground-2 tabular-nums" data-card-total>{tableTotal(batch)}</p>}
        {onOpenChat && card.chatId && (
          <button type="button" onClick={() => onOpenChat(card.chatId!)} aria-label={`Open the task: ${title}`}
            className="flex flex-none items-center gap-0.5 pt-0.5 text-sm text-foreground-3 hover:text-foreground">
            Open<Icon name="chevron_right" size={17} />
          </button>
        )}
      </div>
      {batch && rows.length > 0 && (table ? (
        <div className="px-4.5">
          <table className="w-full border-collapse text-sm" data-card-rows>
            <thead>
              <tr className="border-b border-divider text-left text-xs text-muted-foreground">
                <th scope="col" className="py-2 pr-3 font-medium">{batch.heads!.ref}</th>
                <th scope="col" className="py-2 pr-3 font-medium">{batch.heads!.change}</th>
                <th scope="col" className="py-2 text-right font-medium">{batch.heads!.amount}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-b border-divider align-baseline">
                  <td className="py-2.25 pr-3 font-mono text-xs whitespace-nowrap text-muted-foreground">{r.ref}</td>
                  <td className="py-2.25 pr-3 wrap-anywhere">{r.change}</td>
                  <td className="py-2.25 text-right whitespace-nowrap text-foreground-2 tabular-nums">{r.amount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="m-0 mx-4.5 list-none border-t border-divider p-0" data-card-rows>
          {rows.map((r, i) => <ItemRowView key={i} row={r} detail={batch.firstDetails?.[i]} />)}
        </ul>
      ))}
      {!gone && card.says && <p className="m-0 mx-4.5 mb-2.5 text-sm text-pretty text-foreground wrap-anywhere" data-card-says>{card.says}</p>}
      {unreviewed && <p className="m-0 mx-4.5 mb-2.5 text-sm text-pretty text-muted-foreground" data-card-unreviewed>{unreviewedText(card)}</p>}
      {!batch && <SingleRows card={card} args={args} limit={rowCap} />}
      {cardJoiners && <p className="m-0 mx-4.5 mt-2.5 text-sm text-pretty text-muted-foreground" data-card-joiners>{JOINER_NOTE}</p>}
      {!batch && !gone && singleHidden > 0 && (
        <div className={CARD_MORE} data-card-more>
          <span className="text-muted-foreground">{card.says ? inputsText(singleHidden) : `and ${fmtCount(singleHidden, display())} more`}</span>
          <Button variant="link" size="sm" className="px-0 text-brand-text" onClick={openSingle} aria-haspopup="dialog"
            aria-label={`${card.says ? 'Show more' : `Show ${fmtCount(singleHidden, display())} more`}: ${title}`}>
            {card.says ? 'Show more' : `Show ${fmtCount(singleHidden, display())} more`}
          </Button>
        </div>
      )}
      {!batch && card.detail?.note && <p className="m-0 mx-4.5 mt-2 text-sm text-muted-foreground" data-card-detail-note>{card.detail.note}</p>}
      {batch && (more > 0 || fullList) && (
        <div className={CARD_MORE} data-card-more>
          <span className="text-muted-foreground">{more > 0 ? moreItemsText(batch, more) : ''}</span>
          {fullList && (
            <Button variant="link" size="sm" className="px-0 text-brand-text" {...pressStart('see-all')} onClick={openSheet}
              aria-haspopup="dialog" aria-label={`See all ${count}: ${title}`}>
              {`See all ${count}`}
            </Button>
          )}
        </div>
      )}
      {risk && <p className="m-0 mx-4.5 mt-2.5 text-sm text-muted-foreground" data-card-risk>{risk}</p>}
      {waitingLapse && <p className="m-0 mx-4.5 mt-3 text-sm text-warning-text">{card.lapsed}</p>}
      {outcome && <p className="m-0 mx-4.5 mt-3 text-sm font-strong text-foreground-2">{outcome}</p>}
      {leftOver > 0 && card.state !== 'waiting' && <p className="m-0 mx-4.5 mt-1 text-sm text-foreground-2" data-left-over>{moreArrivedText(leftOver)} They're in Approvals.</p>}
      {always && (
        // Kept in place while the failure stands where the buttons were (its height stays), but unseen: no button it explains.
        <p id={alwaysId} className={cn('m-0 mx-4.5 mt-3 text-sm text-pretty text-muted-foreground wrap-anywhere', failed !== null && 'invisible')} data-card-always>
          <b className="font-strong text-foreground">{alwaysLabel(card)}</b> covers {always}
        </p>
      )}
      {/* Read again and failed: said where its buttons were, with Try again (they'd act on a card it couldn't check). */}
      {failed !== null && (
        <div data-card-actions="failed" className={cn(CARD_ACTIONS_ROW, 'items-center')} role="alert">
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">{failed}</span>
          <Button variant="outline" onClick={() => { setFailed(null); void load() }}>Try again</Button>
        </div>
      )}
      {failed === null && buttons.length > 0 && (
        <div data-card-actions className={CARD_ACTIONS_ROW}>
          {buttons.map(b => (
            <Button key={b.key} variant={b.primary ? 'primary' : 'outline'} disabled={held} {...pressStart(b.key)} onClick={() => press(b)}
              aria-label={b.kind === 'answer' ? undefined
                // The tool's level covers every use of it, not this one call: its title's count would mislead.
                : b.kind === 'level' ? `${b.label} in ${card.tool.label}` : `${b.label}: ${title}`}
              aria-describedby={always && b.key === 'always' ? alwaysId : undefined}>{b.label}</Button>
          ))}
        </div>
      )}
      {/* A batch's unclear items are settled one at a time, in its full list. */}
      {failed === null && buttons.length === 0 && checksEach(card) && !gone && (
        <div data-card-actions className={CARD_ACTIONS_ROW}>
          <Button variant="primary" onClick={e => { rememberTrigger(e.currentTarget); setSheet(card) }} aria-haspopup="dialog">Check each change</Button>
        </div>
      )}
      {refusal && !sheet && <p role="alert" className="m-0 mx-4.5 mt-3 text-sm text-destructive-text">{refusal}</p>}
      {sheetProps && <Suspense fallback={null}><BatchSheet {...sheetProps} /></Suspense>}
      {cardSheetProps && (
        <Suspense fallback={null}>
          <CardSheet {...cardSheetProps}><SheetDetails card={card} unreviewed={unreviewed} args={args} /></CardSheet>
        </Suspense>
      )}
    </div>
  )
}
