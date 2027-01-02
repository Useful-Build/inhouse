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
// The approval card redesign (Dec 18): a meta line (logo, tool, kicker, time) over a title that never changes, a hairline
// that fills while the card goes out, the outcome on its own line, and the answers (CardAnswers.tsx), which fold away once
// it's done. Its states are data attributes the looks in index.css follow (`data-phase`, `data-out`, `data-struck`).
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { agent } from '../../agent'
import { useAgentData } from '../../state/store'
import type { ActionCard, ActionStep } from '../../agent/types'
import type { KeyboardEvent, MouseEvent } from 'react'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import { useUi } from '../../state/store'
import { cn } from '@/lib/utils'
import { focusBack } from '@/lib/focus-back'
import { Button, Icon } from '../../ui'
import {
  answerable, answeredAs, answeredToast, batchApprovedToast, buttonsOf, CHECK_EACH, coversOf, isTable, itemsText, kickerTone, metaOf, moreArrivedText,
  moreItemsText, outcomeOf, OPEN_STATES, phaseOf, refusalOf, riskLine, settleDelayMs, settling, showsFullList, stepsApprovedToast, unreadText,
} from './ask-card'
import type { Answer, CardButton, Whose } from './ask-card'
import { hasSettledDetails, whoseCard } from './ask-card'
import { readAsks } from '../../shell/asks-count'
import { openActions } from '../approvals/open-questions'
import { rememberTrigger } from '../../ui/dialogs'
import { fmtAskedAgo, fmtCount } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { goRoutine } from '../routine-route'
import { fromRoutineWords } from '../routine-lines'
import type { BatchSheetProps } from './BatchSheet'
import type { CardSheetProps } from './CardSheet'
import { ItemRowView } from './ItemRow'
import { cardTitle } from './item-detail'
import { SheetDetails, singleCount, SingleRows, singleTake } from './card-rows'
import { ORDER_ROWS, OrderLine, OrderRows } from './OrderRows'
import { FixSteps, StepsLogos } from './FixSteps'
import { stepsRisk } from './fix-steps'
import { amountFirst, pricedNow } from './spend-words'
import { SpendRows } from './SpendRows'
import { argRows, ARGS_SHOWN, hasJoiners, inputsOf, isUnreviewed, JOINER_NOTE, UNKNOWN_ROWS, unreviewedText } from './unreviewed'
import { ACTION_CARD, ACTION_CARD_LOADING, CARD_ROWS, KICKER_TONE } from './ask-look'
import { CardAnswers } from './CardAnswers'
import { CHANGE, ChangeSlot, focusChange, NO_CHANGE } from './change-slot'
import type { ChangeDraft } from './change-slot'
import { CardLogo } from './card-logo'
import { CardSkeleton } from './CardSkeleton'
import { CardFrame, FrameDetails, FRAMED } from './CardFrame'
import { isRisky } from './frame-rows'
import { actionRead, lastCard, noteShownAction, notePress, useCardFolds } from './card-fold'
import { approveForLevel, levelChangedText, levelFailedText, levelPendingToast, levelSetToast, setLevelAfter, settledForLevel } from './allow-tool'
import type { LevelTool } from './allow-tool'

/** How often a waiting batch reads itself: items joining it keep its rev, so no `action.updated` names them. */
export const BATCH_REFRESH_MS = 5000

// The full list loads with its first opening, outside Today's first load (scripts/check-bundle.mjs). A module Vite's
// preload-error handling left undefined never settles, so the fallback (nothing) stays until the reload.
export const BatchSheet = lazy(async () => {
  const m = await import('./BatchSheet')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.BatchSheet }
})

const CardSheet = lazy(async () => {
  const m = await import('./CardSheet')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.CardSheet }
})

/** A settled card's panel offers no answer: it has no buttons. */
export const NO_ANSWER = () => { throw new Error('Inhouse: a settled card has no answer to send.') }
const NO_PRESS = () => ({})

/**
 * A settled single approval folded into its turn's steps (CardSteps.tsx): what it asked to do stays a click away, in the
 * card's own panel, with nothing to press. Null when the card has nothing past its title (or is a batch: See all).
 */
export function SettledCardDetails({ card, className }: { card: ActionCard; className?: string }) {
  const [open, setOpen] = useState(false)
  const unreviewed = isUnreviewed(card)
  const asked = inputsOf(card).card
  const args = unreviewed ? argRows(amountFirst(asked)) : null
  if (!hasSettledDetails(card)) return null
  return (
    <>
      <Button variant="link" size="sm" className={className} aria-haspopup="dialog" aria-label={`Show details: ${cardTitle(card)}`}
        onClick={e => { rememberTrigger(e.currentTarget); setOpen(true) }}>
        Show details
      </Button>
      {open && (
        <Suspense fallback={null}>
          <CardSheet card={card} whose={null} busy={false} refusal={null} onClose={() => setOpen(false)} onAnswer={NO_ANSWER} {...NO_CHANGE} buttons={[]} pressStart={NO_PRESS}>
            {card.steps ? <FixSteps card={card} className="mt-1 px-5" /> : <SheetDetails card={asked} unreviewed={unreviewed} args={args} className="px-5" />}
          </CardSheet>
        </Suspense>
      )}
    </>
  )
}

/** Under a card that says its call in plain sentences: how many inputs wait behind Show more. */
const inputsText = (n: number): string => `${fmtCount(n, display())} ${n === 1 ? 'input' : 'inputs'}`

const GONE_KICKER = 'No longer there'
const GONE_TEXT = "This isn't there any more."

/** How long the going line stays to lift away once the outcome arrives: its 340ms rise, and the outcome's first words. */
const LEAVE_MS = 600

/** A sentence as inline words with their spaces, each its own span, so it can arrive word by word and still read whole. */
function Words({ text, on, past }: { text: string | null; on: boolean; past?: boolean }) {
  if (!text) return null
  return (
    <span data-outcome-line data-on={on || undefined} data-past={past || undefined} aria-hidden={past ? true : undefined}>
      {text.split(' ').map((w, i, all) => <span key={i} data-word>{i < all.length - 1 ? `${w} ` : w}</span>)}
    </span>
  )
}

/** How long the answers take to fold away (index.css `[data-card-fold]`), after which they leave the card. */
const FOLD_MS = 520

/** A card as read, and when (on the browser's clock). */
interface Read { card: ActionCard; at: number }

/** The failure that stands where a card's answers were when it couldn't read itself again: why, and Try again. */
export const CARD_ACTIONS_ROW = 'flex flex-wrap items-center gap-3 pt-4 text-sm text-destructive'

/** The line under the rows: how many more there are, then the link to them. */
function MoreLine({ text, children }: { text: string; children?: ReactNode }) {
  return <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2.5 text-sm text-muted-foreground" data-card-more>{text && <span>{text}</span>}{children}</div>
}
const MORE_LINK = 'p-0 text-sm font-medium text-foreground-2 underline decoration-border-strong underline-offset-3 transition-colors hover:decoration-current'
/** A batch whose unclear items are settled one at a time, in its full list ("Check each change"). */
const checksEach = (card: ActionCard) => !!card.batch && card.state === NEEDS_CHECK && card.can.resolve
/** A card with something to press: its buttons, Check each change, or a whole fix's step that needs a check. */
const pressable = (card: ActionCard) => buttonsOf(card).length > 0 || checksEach(card) || card.steps?.items.some(s => s.canResolve && s.state === NEEDS_CHECK) === true

/** What's left of a bulk change stopped: a whole fix's is its step's, on its own id and rev. */
const stopRest = (card: ActionCard): Promise<ActionCard> => {
  const { id, rev } = card.steps?.items.find(s => s.canStop) ?? card
  return agent.stopAction(id, rev)
}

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
  // Redrawn when the store's card moves, so a card it tells settled shows at once (`told` below).
  useCardFolds()
  const last = lastCard(actionId)
  // A routine's run report shows its asks to the whole team: a teammate's card says whose it is, never "your approval".
  const { people } = useAgentData()
  const whoseOf = (card: ActionCard) => whoseCard(card, agent.me()?.memberId, id => people.members.find(m => m.id === id)?.name)
  return (
    <AskCard key={actionId} actionId={actionId} onChange={noteShownAction} seen={last && { card: last, at: 0 }} told={last} whoseOf={whoseOf}
      initial={thread instanceof Promise ? undefined : thread} reading={thread instanceof Promise ? thread : undefined} />
  )
}

/**
 * `actionId` names the card; `initial` is the card when the caller has already read it (Approvals' list). `seen` is the
 * card as last read in this tab, and when: drawn at once, never trusted (it may have been decided anywhere since), so it
 * is read again on every mount and its buttons wait for that read. `reading` is a read of the card already out, taken as
 * its first read. `onChange`
 * hears every newer card (an answer, a re-read). `onOpenChat` adds an Open link for a card whose chat this person may
 * open (`chatId` is set). `whose` is the asker's name when the card isn't the viewer's own (ask-card.ts `whoseCard`);
 * `whoseOf` works it out from the card as read, for a caller that doesn't know the card yet (the chat's part). `told` is the
 * newest card the thread's store knows (the chat's page read it): one newer than this card's own is drawn at once, so a card
 * the store knows settled never keeps its open look while its own read is still out. `onAnswered` hears the card once an
 * answer given here went through, and then says so itself (no toast, but for the permission Always allow makes): never for "Always allow this tool", whose level is
 * set, or refused, on this card after its use settles. `onRefused`: an answer given here didn't go through.
 * `hints` shows the answers' keys. `framed`: on Approvals on a computer, where every card is one height (CardFrame.tsx), and
 * a risky card that can't show all of what it does is approved in its panel, with every row in view.
 */
export function AskCard({ actionId, initial, seen, told, reading, onChange, onAnswered, onRefused, hints, onOpenChat, whose: whoseGiven = null, whoseOf, framed = false, className }: {
  actionId: string; initial?: ActionCard; seen?: Read; told?: ActionCard; reading?: Promise<ActionCard>; onChange?: (card: ActionCard) => void; onAnswered?: (card: ActionCard, by: CardButton['kind']) => void; onRefused?: () => void; hints?: boolean; onOpenChat?: (chatId: string) => void
  whose?: Whose; whoseOf?: (card: ActionCard) => Whose; framed?: boolean; className?: string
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
  // The answers' fold, to tell whether the keyboard is on one of them when the card is decided elsewhere.
  const foldRef = useRef<HTMLDivElement>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // What the person wants changed ("Change something"): the words typed, kept over a Cancel and a refused send, and whether
  // the form stands where the answers were.
  const [change, setChange] = useState<ChangeDraft>({ open: false, text: '' })
  // The answer pressed on this card, with the answers and the card it was pressed on: kept drawn (the pressed one marked)
  // while its press is out and while the card goes out, then folded away. A card read cold as going out has none.
  const [pressed, setPressed] = useState<{ key: string; answers: readonly Answer[]; card: ActionCard } | null>(null)
  // Set at once on a press (state lags a render), so a double click can't send twice.
  const pressing = useRef(false)
  // The card on screen when a press began on a button (pointer down, or Space or Enter down), bound to that button: a
  // batch whose count grew before the click lands still answers for what its button said then. A press that ends without
  // a click on it (dragged off, cancelled, focus gone) leaves nothing behind for a later press.
  const pressedOn = useRef<{ key: string; card: ActionCard } | null>(null)
  // The full list is open, with the card as it was when it opened: its answer covers that card's items and totals.
  const [sheet, setSheet] = useState<ActionCard | null>(null)
  // Whether a value on the card, or a row or a value in its panel, is still folded behind Show all.
  const [cardFolded, setCardFolded] = useState(false)
  const [sheetFolded, setSheetFolded] = useState(false)
  // Whether the framed card has anything out of sight.
  const [hides, setHides] = useState(false)
  // The most items seen on this batch while it waited (its reads, the full list's pages), and how many the answer left
  // for their own card.
  const tipSeen = useRef(first?.batch?.itemCount ?? 0)
  const [leftOver, setLeftOver] = useState(0)
  const showToast = useUi(s => s.showToast)
  const dismissToast = useUi(s => s.dismissToast)
  const titleId = useId()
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
  // The card as last read here (a press's guess aside), so a card that leaves waiting by itself folds the answers it had.
  const latest = useRef<ActionCard | null>(first ?? null)
  // `fresh` is false for a read that left before a change was heard: drawn (it is still newer than what shows), but it
  // doesn't let held buttons send or clear a failure.
  const take = useCallback((card: ActionCard, fresh = true) => {
    if (card.rev < rev.current || (guessing.current && card.rev === rev.current)) return
    rev.current = card.rev
    // A card that moved by itself (to "Needs a check", back to waiting, settled) changes what waits on this person.
    if (state.current !== null && state.current !== card.state) void readAsks()
    state.current = card.state
    if (card.state === 'waiting' && card.batch) tipSeen.current = Math.max(tipSeen.current, card.batch.itemCount)
    // Answered elsewhere (another tab, an Admin): the answers it showed fold away as a press's do, none marked.
    const prev = latest.current
    latest.current = card
    const shown = prev && answerable(prev) ? (checksEach(prev) ? [CHECK_EACH] : buttonsOf(prev)) : []
    if (prev && shown.length > 0 && !answerable(card) && !pressing.current) {
      setPressed(p => p ?? { key: '', answers: shown, card: prev })
    }
    // The keyboard on one of those answers moves to the title now, before this render disables or hides them: a browser
    // drops focus to the page the moment its button is disabled. A press here already put it on the title.
    if (prev && shown.length > 0 && (card.state !== prev.state || !answerable(card)) && !pressing.current && foldRef.current?.contains(document.activeElement)) headingRef.current?.focus()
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
      else if (rev.current === 0 || unreadRef.current) setFailed(unreadText(e))
      else console.warn('Inhouse: could not read the action again.', e)
    })
  }, [actionId, take])
  const load = useCallback((): Promise<void> => settle(agent.action(actionId)), [actionId, settle])
  // Drawn, but no more trusted than a card from `seen`: it doesn't let held buttons send (only a read after it does).
  useEffect(() => { if (told !== undefined && told.rev > rev.current) take(told, false) }, [told, take])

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
  const whose = whoseGiven ?? (card !== null && whoseOf ? whoseOf(card) : null)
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

  // The card's time moves on between reads: the server's clock at the read, plus the time since on this one, redrawn
  // each minute. A card drawn from what this tab saw before has no read time yet: its server time stands until it's read.
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])
  const askedNow = read === null ? 0 : read.card.serverNow.ms + (read.at > 0 ? Math.max(0, clock - read.at) : 0)

  // A price's time can run out between those minutes: redrawn then, so an old price never stays on screen.
  const priceLeft = read?.card.state === 'waiting' && read.card.spend?.price ? read.card.spend.price.until.ms - askedNow : null
  useEffect(() => {
    if (priceLeft === null || priceLeft <= 0 || priceLeft > 60_000) return
    const t = setTimeout(() => setClock(Date.now()), priceLeft)
    return () => clearTimeout(t)
  }, [priceLeft])

  // The going line ("It's going out now.", or that the rest is stopped) lifts away as the outcome's words arrive in its place, then leaves the card:
  // it never reads on beside the outcome.
  const phaseNow = card === null ? null : gone ? 'gone' : phaseOf(card)
  const [phaseSeen, setPhaseSeen] = useState(phaseNow)
  const [leaving, setLeaving] = useState<string | null>(null)
  const goingNow = card !== null && phaseNow === 'going' ? outcomeOf(card, whose) : null
  const [goingLine, setGoingLine] = useState(goingNow)
  if (goingNow !== null && goingNow !== goingLine) setGoingLine(goingNow)
  // A line that arrives is drawn off first and turns on a frame later, so its words rise in (a transition needs a start).
  // A card read already settled draws its words at once.
  const [arriving, setArriving] = useState(false)
  if (phaseSeen !== phaseNow) {
    setPhaseSeen(phaseNow)
    setArriving(phaseSeen !== null)
    setLeaving(phaseSeen === 'going' && phaseNow === 'done' ? goingLine : null)
  }
  useEffect(() => {
    if (!arriving) return
    let second = 0
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setArriving(false)) })
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second) }
  }, [arriving])
  useEffect(() => {
    if (leaving === null) return
    const t = setTimeout(() => setLeaving(null), LEAVE_MS)
    return () => clearTimeout(t)
  }, [leaving])

  // A card that came to need a check has its own answers: an earlier press's answers never come back after it settles.
  // So does one whose rest can still be stopped: that takes the place of the answer that sent it.
  // Stop itself leaves as soon as nothing is left to stop, while what's on its way finishes: the card already says so.
  const stopOver = card !== null && card.state === 'sending' && pressed !== null && pressed.answers.some(b => b.kind === 'stop')
  if (card !== null && (card.state === NEEDS_CHECK || card.can.stopRest || stopOver) && pressed !== null && !busy) setPressed(null)
  // Once done, the answers pressed here fold away and then leave the card: nothing hidden stays to tab to or read.
  const foldsNow = card !== null && pressed !== null && !gone && failed === null && card.state !== NEEDS_CHECK && phaseOf(card) === 'done'
  useEffect(() => {
    if (!foldsNow) return
    const t = setTimeout(() => setPressed(null), FOLD_MS)
    return () => clearTimeout(t)
  }, [foldsNow])

  if (!card) {
    if (failed === null) return <CardSkeleton className={className} />
    return (
      <div className={cn(ACTION_CARD, ACTION_CARD_LOADING, 'flex-row flex-wrap content-start items-center gap-3 text-approval-row text-destructive', className)}
        data-action-card="loading" role="alert">
        <span className="min-w-0">{failed}</span>
        <Button variant="outline" className="border-border-strong" onClick={() => { setFailed(null); void load() }}>Try again</Button>
      </div>
    )
  }

  /**
   * Sends one press. `shown` is the card whose words were on screen when it began: its rev, and for a batch the items and
   * totals the answer covers (never a newer read's). `item` settles one item of a batch (the full list's). `note` goes with
   * Change something: a No, with what should be different. `step` settles one step of a whole fix, on its own id and rev.
   */
  const send = (b: CardButton, shown: ActionCard, { item, note, step }: { item?: number; note?: string; step?: ActionStep } = {}) => {
    if (pressing.current) return
    pressing.current = true
    setBusy(true)
    setRefusal(null)
    // An item or a step is answered where it stands: the card's own answers and the keyboard stay as they are.
    const whole = item === undefined && step === undefined
    if (whole) setPressed({ key: b.key, answers: buttonsOf(shown), card: shown })
    const covers = coversOf(shown)
    const sent = b.kind === 'level' ? approveForLevel(shown)
      : b.kind === 'answer' ? agent.answerAction(shown.id, shown.rev, b.choice, covers)
      : b.kind === 'change' ? agent.answerAction(shown.id, shown.rev, 'deny', covers, note)
        : b.kind === 'withdraw' ? agent.withdrawAction(shown.id, shown.rev)
        : b.kind === 'stop' ? stopRest(shown)
          : agent.resolveAction((step ?? shown).id, (step ?? shown).rev, b.outcome, item)
    const before = state.current
    // An answer shows on the click's frame: the card as the server will have it (going out, or "You said no"), and the
    // thread's line moves on, before the server's word. Its card replaces the guess; a refusal puts back the card pressed.
    const guess = b.kind === 'change' || (b.kind === 'answer' && b.choice === 'deny') ? 'denied' : b.kind === 'level' || b.kind === 'answer' ? 'approved' : null
    if (guess !== null) {
      guessing.current = true
      setRead(r => ({ card: { ...answeredAs(shown, guess), can: ANSWERED, ...(note !== undefined ? { changeNote: note } : {}) }, at: r?.at ?? 0 }))
      notePress(shown.id, guess)
      // The pressed button goes with the guess: the keyboard stays on the card (its heading), not dropped on the page,
      // so a refusal that brings the buttons back finds the person where they were. An open panel keeps its own.
      if (!sheet) headingRef.current?.focus()
    }
    sent.then(next => {
      guessing.current = false
      take(next)
      notePress(shown.id, null)
      if ((b.kind === 'answer' || b.kind === 'change') && covers && 'upTo' in covers) setLeftOver(Math.max(0, tipSeen.current - covers.upTo))
      // The pressed button is gone with the old state: keep the keyboard on the card (the list stays open for an item).
      // From the list (#581): it gives focus to the heading as it closes, not back to "See all".
      if (whole) {
        if (sheet) { rememberTrigger(headingRef.current); setSheet(null) } else focusBack(headingRef.current)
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
      if (whole && onAnswered) {
        onAnswered(next, b.kind)
        // Only this notice says the agent won't ask again.
        if (b.kind !== 'answer' || b.choice !== 'always') return
      }
      const words = b.kind === 'answer' && b.choice === 'approve' && covers && 'steps' in covers ? stepsApprovedToast(covers.steps)
        : b.kind === 'answer' && b.choice === 'approve' && covers && 'upTo' in covers && shown.batch ? batchApprovedToast(shown.batch, covers.upTo)
          : answeredToast(b.kind === 'answer' ? b.choice : b.kind === 'resolve' ? b.outcome : b.kind, { shown, answered: step ?? next })
      showToast(words, { icon: 'check' })
    }, (e: unknown) => {
      const r = refusalOf(e)
      guessing.current = false
      setPressed(null)
      if (guess !== null) {
        setRead(r => ({ card: shown, at: r?.at ?? 0 }))
        notePress(shown.id, null)
      }
      setRefusal(r.text)
      onRefused?.()
      // Their words come back with the card, while it still waits.
      if (note !== undefined) setChange({ open: true, text: note })
      // The card as it is now: from the conflict, else read again (the buttons follow the server's card). A conflict means
      // someone or something moved the card first, so the badge reads again (once: `take` already did if the state moved).
      if (r.current) take(r.current)
      else void load()
      // An open list starts again from the card as it is now, so its next answer names what it then shows.
      if (r.current) setSheet(s => (s ? r.current : s))
      if (e instanceof AgentError && e.code === 'conflict' && state.current === before) void readAsks()
    }).finally(() => { pressing.current = false; setBusy(false) })
  }
  // The card with its price only while the price stands: what is on screen, so what a press answers and its guess shows.
  const priced = pricedNow(card, askedNow)
  /** The card the press on button `key` began on (else the card now), taken once. */
  const shownFor = (key: string): ActionCard => {
    const p = pressedOn.current
    pressedOn.current = null
    return p && p.key === key ? p.card : priced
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
      onPointerDown: () => { pressedOn.current = { key, card: priced } },
      onKeyDown: (e: KeyboardEvent) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) pressedOn.current = { key, card: priced } },
      onPointerCancel: end, onBlur: end,
    }
  }

  const buttons = gone ? [] : buttonsOf(card)
  const phase = phaseOf(card)
  // Pressed here: the answers stay drawn (the pressed one marked) while the press is out and while the card goes out, then
  // fold away once it's done. A card read cold as going out has none; a needs-a-check card keeps its own.
  const drawn = pressed !== null && !gone && failed === null && card.state !== NEEDS_CHECK && (busy || phase !== 'wait') ? pressed : null
  const folded = drawn !== null && phase === 'done'
  const answers: readonly Answer[] = drawn ? drawn.answers : checksEach(card) && !gone ? [CHECK_EACH] : buttons
  // The form is the card's own only while no panel stands over it: the panel draws its own.
  const asksChange = change.open && !sheet && buttons.some(b => b.kind === 'change')
  const showAnswers = failed === null && answers.length > 0 && (drawn !== null || answerable(card))
  // A card gone from the server (not found on a read) no longer says where it was: it may have gone out or not.
  const outcome = gone ? null : outcomeOf(card, whose)
  const waitingLapse = card.state === 'waiting' && card.lapsed
  const batch = card.batch
  const fullList = !gone && showsFullList(card)
  const sheetProps: BatchSheetProps | null = sheet && sheet.batch ? {
    card, opened: sheet, whose, busy, unread, refusal,
    onClose: () => setSheet(null),
    onSawTip: n => { tipSeen.current = Math.max(tipSeen.current, n) },
    framed, needsAll: framed && isRisky(sheet),
    onAnswer: (b, note) => send(b, sheet, { note }), change, onChange: setChange,
    onResolve: (outcome, n) => send({ kind: 'resolve', outcome, label: '', primary: false, key: 'item' }, card, { item: n }),
  } : null
  const cardSheetProps: Omit<CardSheetProps, 'children'> | null = sheet && !sheet.batch ? {
    card: priced, whose, busy, unread, refusal, onClose: () => setSheet(null), framed, onAnswer: (b, note) => (note === undefined ? press(b) : send(b, priced, { note })), change, onChange: setChange, buttons, pressStart,
  } : null
  const meta = metaOf(card, whose)
  // The kicker's three words, by phase: as it waited (the card as pressed, or as it is), going out, and where it got to.
  const kickers = [
    phase === 'wait' ? meta.kicker : metaOf({ ...(pressed?.card ?? card), state: 'waiting' }, whose).kicker,
    phase === 'going' && !gone ? meta.kicker : 'Approved',
    gone ? GONE_KICKER : phase === 'done' ? meta.kicker : '',
  ]
  const kickerAt = gone || phase === 'done' ? 2 : phase === 'going' ? 1 : 0
  const tone = gone ? 'mute' : kickerTone(card)
  const title = cardTitle(priced)
  // A write on an unreviewed tool says why it asks in its own sentence; the generic risk line adds nothing then.
  const unreviewed = !gone && isUnreviewed(card)
  // A tool nobody has reviewed: what a person needs first leads its inputs.
  const inputs = inputsOf(card)
  const args = unreviewed ? argRows(amountFirst(inputs.card)) : null
  const { steps } = card
  const quiet = unreviewed && (!card.reviewed || !!card.spend || !!card.movesMoney)
  const risk = gone || quiet ? null : steps ? stepsRisk(card) : riskLine(card)
  const table = !!batch && isTable(batch)
  const rows = batch ? batch.firstRows.slice(0, CARD_ROWS) : []
  const more = batch ? batch.itemCount - rows.length : 0
  // A card that says its call in plain sentences (`says`) keeps every input behind Show more. So does one whose rows say
  // what a spend makes. Never one that moves real money, a refund too: it shows every row (as many as the panel opens
  // with), since any of them may be how much, for what or who gets it. Never one on a tool nobody has reviewed either,
  // where only the rows say what the call does.
  const said = !inputs.unknown && !card.movesMoney && (!!card.says || (card.spend !== undefined && card.spend.makes !== 'other'))
  // One that reaches a customer or can't be taken back shows every row too while they're few: what it doesn't do ("No
  // refund is issued") is what a person would get wrong. A long one (a price list) keeps the usual cap.
  const weighty = (card.guardrail === 'customer' || card.guardrail === 'destructive') && singleCount(card, args) <= UNKNOWN_ROWS
  const rowCap = said ? 0 : inputs.unknown ? inputs.cap : card.movesMoney || card.guardrail === 'money' || weighty ? ARGS_SHOWN : CARD_ROWS
  // A purchase order's products are a table while it's open, and one line once it's answered.
  const order = gone ? undefined : card.purchaseOrder
  const singleHidden = batch || steps ? 0 : order ? (phase === 'done' ? 0 : Math.max(0, order.lines.length - ORDER_ROWS)) : Math.max(0, singleCount(card, args) - rowCap)
  // The joiner note is on the card only when a row it shows holds a joiner (the rest is in the panel, which notes it for all).
  const cardTake = singleTake(card, args, rowCap).takeMain
  const cardJoiners = unreviewed && hasJoiners(args !== null ? args.slice(0, cardTake).flatMap(r => [r.label, r.value]) : inputs.card.lines.slice(0, cardTake))
  const openSingle = (e: MouseEvent<HTMLButtonElement>) => { rememberTrigger(e.currentTarget); setSheet(card) }
  const count = batch ? itemsText(batch) : ''
  // The list loads with its first opening: its trigger is remembered now, so focus comes back to it on close (#581).
  const openSheet = (e: MouseEvent<HTMLButtonElement>) => { rememberTrigger(e.currentTarget); setSheet(shownFor('see-all')) }
  // After the outcome, what the card asked steps back; the title of a No (or a card taken back) is struck through, one sent back
  // for a change isn't: it's still wanted.
  const out = phase === 'done' && !gone
  const struck = (card.state === 'denied' && card.changeNote === undefined) || card.state === 'undone'
  // A yes that would cover something out of sight is given in the panel instead, where every row shows.
  const viaPanel = framed && hides && isRisky(priced)
  // A whole fix being worked through keeps its steps, which open and are settled on the card itself.
  const inFrame = framed && !gone && (!steps || card.state === 'waiting')
  const pressAnswer = (a: Answer, e: MouseEvent<HTMLButtonElement>) => {
    if (a.kind === 'list') { rememberTrigger(e.currentTarget); setSheet(card); return }
    if (viaPanel && (a.kind === 'level' || (a.kind === 'answer' && a.choice !== 'deny'))) {
      rememberTrigger(e.currentTarget)
      setSheet(shownFor(a.key))
      return
    }
    if (a.kind === 'change') { setRefusal(null); setChange(c => ({ ...c, open: true })); return }
    press(a)
  }
  // The level covers every use of the tool, not this one call: its title's count would mislead.
  const labelOf = (a: Answer): string | undefined =>
    a.kind === 'answer' || a.kind === 'list' || a.kind === 'change' ? undefined : a.kind === 'level' ? `${a.label} in ${card.tool.label}` : `${a.label}: ${title}`
  return (
    <div role="group" aria-labelledby={titleId} data-action-card={gone ? 'gone' : card.state} data-action-id={card.id}
      data-phase={gone ? 'gone' : phase} data-out={out || undefined} data-struck={struck || undefined} data-sent={(card.state === 'sent' && !card.toolError && !card.partDone) || undefined}
      className={cn(ACTION_CARD, framed && FRAMED, className)}>
      <div className="flex min-h-4.5 min-w-0 items-center gap-1.5 text-approval-meta text-muted-foreground" data-card-meta>
        {/* A whole fix's title already names its tools: the marks stand for them here. */}
        {steps ? <StepsLogos steps={steps.items} /> : <CardLogo accountId={card.tool.accountId} />}
        <span className={steps ? 'sr-only' : 'mr-1 font-medium whitespace-nowrap text-foreground-2'} data-card-tool>{meta.tool}</span>
        {/* The kicker rolls: what it waited for, then that it goes out, then where it got to, each up from below. */}
        <span className="min-w-0" data-kicker-roll>
          {kickers.map((k, i) => (
            <span key={i} data-kicker-word data-on={i === kickerAt || undefined} data-past={i < kickerAt || undefined}
              aria-hidden={i === kickerAt ? undefined : true} {...(i === kickerAt ? { 'data-card-kicker': '' } : {})} className={cn(i === 2 && KICKER_TONE[tone])}>
              {k}
            </span>
          ))}
        </span>
        {/* Timed on the server's clock as it answered the read: a device's wrong clock never puts an ask in the future. */}
        <span className="ml-auto pl-2.5 text-approval-small whitespace-nowrap tabular-nums" data-card-time>{fmtAskedAgo(card.askedAt, askedNow, display())}</span>
        {onOpenChat && card.chatId && (
          <button type="button" onClick={() => onOpenChat(card.chatId!)} aria-label={`Open the task: ${title}`}
            className="-my-0.75 -mr-1.5 ml-1 flex h-6 flex-none items-center gap-px rounded-approval-open pr-1 pl-2 font-medium text-foreground-2 transition-colors hover:bg-answer-tint">
            Open<Icon name="chevron_right" size={14} />
          </button>
        )}
      </div>
      <h3 id={titleId} ref={headingRef} tabIndex={-1}
        className={cn('m-0 text-approval-title leading-tight font-semibold tracking-approval-title text-balance wrap-anywhere rounded-xs', framed ? 'mt-2.5' : 'mt-3',
          (gone || card.state === 'withdrawn' || card.state === 'expired') && 'text-foreground-3')}>
        <span data-card-strike>{title}</span>
      </h3>
      {/* The line under the ask: it fills while the card goes out, never claiming it's done until the server says so. */}
      <div aria-hidden="true" className="relative mt-3 h-px overflow-hidden bg-divider" data-card-line><span /></div>
      {/* A routine drafted it: the line opens that run's report (or the routine, for a run this person can't read). */}
      {card.routineRun && (
        <button type="button" data-card-routine onClick={() => goRoutine(card.routineRun!.routineId, card.routineRun!.runChatId ?? null)}
          className="mt-2.5 flex items-center gap-1.5 self-start text-left text-sm text-foreground-3 transition-colors hover:text-foreground">
          <Icon name="event_repeat" size={15} className="flex-none" />{fromRoutineWords(card.routineRun, nowOf())}
        </button>
      )}
      {inFrame ? <CardFrame card={priced} fit={`${phase}|${hints}|${refusal !== null}`} grows={asksChange} onMore={batch ? openSheet : openSingle} onHides={setHides} /> : <>
      {!gone && card.says && <p className="m-0 mt-2.5 text-base leading-prose text-pretty text-foreground-2 wrap-anywhere" data-card-says>{card.says}</p>}
      {!gone && <SpendRows card={priced} />}
      {unreviewed && !card.reviewed && !card.spend && !card.movesMoney && <p className="m-0 mt-2.5 text-sm leading-normal text-pretty text-foreground-3" data-card-unreviewed>{unreviewedText(card)}</p>}
      {batch && rows.length > 0 && (table ? (
        <table className="mt-2 w-full border-collapse text-approval-row text-foreground-2" data-card-rows>
          <thead>
            <tr className="border-b border-divider text-left text-approval-small text-muted-foreground">
              <th scope="col" className="min-w-12 pt-1 pr-3 pb-1.5 font-medium">{batch.heads!.ref}</th>
              <th scope="col" className="pt-1 pr-3 pb-1.5 font-medium">{batch.heads!.change}</th>
              <th scope="col" className="pt-1 pb-1.5 text-right font-medium">{batch.heads!.amount}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-divider align-baseline last:border-b-0">
                <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap text-muted-foreground">{r.ref}</td>
                <td className="py-2 pr-3 leading-body wrap-anywhere">{r.change}</td>
                <td className="py-2 text-right whitespace-nowrap tabular-nums">{r.amount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className="m-0 mt-2 list-none p-0" data-card-rows>
          {rows.map((r, i) => <ItemRowView key={i} row={r} detail={batch.firstDetails?.[i]} />)}
        </ul>
      ))}
      {steps && (
        <FixSteps card={card} className="mt-1" busy={busy || unread || gone || failed !== null}
          onResolve={(step, outcome, item) => send({ kind: 'resolve', outcome, label: '', primary: false, key: 'step' }, card, { step, item })} />
      )}
      {order && (phase === 'done' ? <OrderLine order={order} /> : <OrderRows order={order} limit={ORDER_ROWS} />)}
      {!batch && !steps && !card.purchaseOrder && <SingleRows card={inputs.card} args={args} limit={rowCap} onFolded={setCardFolded} />}
      {cardJoiners && <p className="m-0 mt-2.5 text-sm leading-normal text-pretty text-foreground-3" data-card-joiners>{JOINER_NOTE}</p>}
      {!batch && !gone && singleHidden > 0 && (
        <MoreLine text={said ? inputsText(singleHidden) : `and ${fmtCount(singleHidden, display())} more`}>
          <button type="button" className={MORE_LINK} onClick={openSingle} aria-haspopup="dialog"
            aria-label={`${said ? 'Show more' : `Show ${fmtCount(singleHidden, display())} more`}: ${title}`}>
            {said ? 'Show more' : `Show ${fmtCount(singleHidden, display())} more`}
          </button>
        </MoreLine>
      )}
      {!batch && card.detail?.note && <p className="m-0 mt-2.5 text-sm leading-normal text-foreground-3" data-card-detail-note>{card.detail.note}</p>}
      {batch && !gone && (more > 0 || fullList) && (
        <MoreLine text={more > 0 ? moreItemsText(batch, more) : ''}>
          {fullList && (
            <button type="button" className={MORE_LINK} {...pressStart('see-all')} onClick={openSheet} aria-haspopup="dialog" aria-label={`See all ${count}: ${title}`}>
              {`See all ${count}`}
            </button>
          )}
        </MoreLine>
      )}
      {risk && <p className="m-0 mt-2.5 text-approval-meta font-medium text-warning-text" data-card-risk>{risk}</p>}
      {waitingLapse && <p className="m-0 mt-2.5 text-sm leading-normal text-warning-text">{card.lapsed}</p>}
      </>}
      {/* Animated word by word, the words still read as one sentence: inline spans with their spaces, in one live line. */}
      <p aria-live="polite" className={cn('m-0', gone ? 'mt-2 text-approval-row text-foreground-3' : 'grid text-base font-medium text-foreground', (outcome || leaving) && 'mt-3')} data-card-outcome>
        {gone ? GONE_TEXT : (
          <>
            <Words text={phase === 'going' ? outcome : leaving} on={phase === 'going' && !arriving} past={phase !== 'going'} />
            <Words text={phase === 'going' ? null : outcome} on={!arriving} />
          </>
        )}
      </p>
      {!gone && card.changeNote !== undefined && (
        <p className="m-0 mt-2 border-l-2 border-border-strong pl-3 text-sm leading-normal whitespace-pre-wrap text-foreground-2 wrap-anywhere" data-card-change>
          <span className="sr-only">What should change: </span>{card.changeNote}
        </p>
      )}
      {leftOver > 0 && card.state !== 'waiting' && <p className="m-0 mt-2 text-sm leading-normal text-foreground-3" data-left-over>{`${moreArrivedText(leftOver)} They're in Approvals.`}</p>}
      {/* Read again and failed: said where its answers were, with Try again (they'd act on a card it couldn't check). */}
      {failed !== null ? (
        <div data-card-actions="failed" className={CARD_ACTIONS_ROW} role="alert">
          <span className="min-w-0 flex-1">{failed}</span>
          <Button variant="outline" className="border-border-strong" onClick={() => { setFailed(null); void load() }}>Try again</Button>
        </div>
      ) : showAnswers && (
        <div ref={foldRef} className="grid" data-card-fold={folded ? 'folded' : 'open'} inert={folded || undefined}>
          {/* Wide enough that a quiet first answer, pulled 14px left, keeps its whole focus ring. */}
          <div className="-mx-4.5 min-h-0 overflow-hidden px-4.5 pb-1">
            {asksChange && drawn === null ? (
              <ChangeSlot inChannel={card.inChannel} text={change.text} onText={text => setChange({ open: true, text })} busy={busy || unread} className="pt-4" onSend={note => send(CHANGE, priced, { note })}
                onCancel={() => { flushSync(() => setChange(c => ({ ...c, open: false }))); focusChange(foldRef.current) }} />
            ) : <>
            {/* The going answer isn't busy: it keeps its arrow out at full strength while the line says it goes. */}
            <CardAnswers card={drawn?.card ?? priced} answers={answers} place="card" hides={inFrame ? (viaPanel ? 'first' : hides && 'panel') : singleHidden > 0 ? 'more' : cardFolded && 'all'} snug={framed} hints={hints} busy={busy && phase !== 'going'} unread={unread}
              kept={!answerable(card)} pressed={pressed?.key ?? null} going={drawn !== null && phase !== 'wait'}
              onPress={pressAnswer} pressStart={pressStart} labelOf={labelOf} />
            </>}
          </div>
        </div>
      )}
      {refusal && !sheet && <p role="alert" className="m-0 mt-2.5 text-sm leading-normal text-destructive-text">{refusal}</p>}
      {sheetProps && <Suspense fallback={null}><BatchSheet {...sheetProps} /></Suspense>}
      {cardSheetProps && (
        <Suspense fallback={null}>
          {framed ? <CardSheet {...cardSheetProps} waits={sheetFolded}><FrameDetails card={priced}>{steps ? <FixSteps card={card} whole onWaits={setSheetFolded} /> : order && <OrderRows order={order} />}</FrameDetails></CardSheet>
            : <CardSheet {...cardSheetProps} hides={sheetFolded && 'all'}><SheetDetails card={inputs.unknown ? { ...priced, lines: inputs.card.lines } : priced} unreviewed={unreviewed} args={args} onFolded={setSheetFolded} className="px-5" /></CardSheet>}
        </Suspense>
      )}
    </div>
  )
}
