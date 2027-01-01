// A connect card's body (the agent's connect proposal): the tool, the host its sign-in is at, what it starts with, and
// Connect or Not now. Small on purpose: never a tool list. QuestionCard.tsx draws it in place of a question's options,
// in the chat and on Approvals alike.
//  - A catalog tool connects in one click: Connect signs in at the entry's own login host (from-chat.ts), the sign-in
//    comes back to this chat (connect/pending.ts), and the card finishes it there and answers Connect, which resumes the
//    agent's turn with the tools.
//  - An address Inhouse doesn't know goes to the connect dialog, which checks it, signs in and reviews its tools; its
//    Confirm answers the card.
//  - A card for the Admin alone ("Only you") goes to that dialog too, opened on "Just me": the one click makes only the
//    team's connection.
//  - Only an Admin connects: anyone else sees why, and only Not now. The demo connects from the Connectors page only (its
//    catalog sign-in address is empty, which connectCatalog would read as moved), so its card points there.
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import { agent, demo } from '../../agent'
import type { Question } from '../../agent/types'
import type { ConnectProposal } from '../../../shared/contract/questions'
import { SEES_AS_ONE_LINE, catalogEntry } from '../../../shared/catalog'
import { intent } from '../../lib/intent'
import { useResetOnRestore } from '../../lib/use-reset-on-restore'
import { preloadPage } from '../../shell/page-chunks'
import { useUi } from '../../state/store'
import { Button } from '../../ui'
import { STOP_TEXT, connectCatalog, connectedSummary, entryLoginHost, proposalName } from '../tools/connect/from-chat'
import type { ModeCounts } from '../tools/connect/flow'
import { leaveFor } from '../tools/connect/leave'
import { connectedFor, forgetChatConnect, forgetPending, readChatConnect, rememberChatConnect, rememberPending } from '../tools/connect/pending'
import { noticeOf } from '../tools/connect/words'

const CONNECT = 'Connect'
const NOT_NOW = 'Not now'

type Phase =
  | { at: 'idle' } | { at: 'working' } | { at: 'leaving' }
  | { at: 'note'; text: string; open: { tool: string } | 'connect' | null }
  | { at: 'done'; counts: ModeCounts; id: string; name: string }

export function ConnectBody({ question, connect, open, busy, onAnswer }: {
  question: Question; connect: ConnectProposal; open: boolean; busy: boolean; onAnswer: (choice: string) => void
}) {
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const go = useUi(s => s.go)
  const openTool = useUi(s => s.openTool)
  const [phase, setPhase] = useState<Phase>({ at: 'idle' })
  const alive = useRef(true)
  const rootRef = useRef<HTMLDivElement>(null)
  const statusRef = useRef<HTMLSpanElement>(null)
  // Whether the keyboard was inside this card: focusin sets it, a blur to a real element outside clears it (a blur to
  // nowhere, from a button going disabled or away, leaves it, so the settle below can still tell where it was).
  const inside = useRef(false)
  const shown = useRef(open)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // Back from the tool's sign-in can restore this card from the browser's back-forward cache with Connect still disabled.
  useResetOnRestore(() => setPhase(p => (p.at === 'leaving' ? { at: 'idle' } : p)))

  const entry = connect.kind === 'catalog' ? catalogEntry(connect.catalogKey) : null
  const name = proposalName(connect)
  const personal = question.connectWho === 'me'
  const host = entry !== null ? entryLoginHost(entry) : connect.kind === 'address' ? connect.host : null
  const manage = !!me?.can.editTechnical && demo === null && question.chatId !== null
  const unknownKey = connect.kind === 'catalog' && entry === null

  async function catalog(leave: boolean): Promise<void> {
    if (entry === null || question.chatId === null) return
    setPhase({ at: 'working' })
    try {
      const step = await connectCatalog(agent.connections, entry, { leave })
      if (!alive.current) return
      if ('signIn' in step) {
        // Back from the sign-in, the browser lands on this chat, and this card finishes the connect.
        rememberPending(step.connection.id)
        rememberChatConnect({ chatId: question.chatId, questionId: question.id, slug: step.connection.slug, kind: 'catalog' })
        setPhase({ at: 'leaving' })
        leaveFor(step.signIn)
        return
      }
      if ('connected' in step) {
        void agent.retry('tools')
        setPhase({ at: 'done', counts: step.counts, id: step.connected.id, name: step.connected.name })
        onAnswer(CONNECT)
        return
      }
      setPhase({ at: 'note', text: STOP_TEXT[step.stop](entry.name), open: step.connection !== null && step.open === 'tool' ? { tool: step.connection.id } : 'connect' })
    } catch (e) {
      forgetPending()
      if (alive.current) setPhase({ at: 'note', text: noticeOf(e, 'signin').text, open: null })
    }
  }

  // Back from a sign-in this card started: finish it here (never a new sign-in), once. Who may connect can arrive after
  // the card is drawn, so this waits for it. A card already answered or expired drops its way back, so a stale one never
  // finishes, or steers, anything later.
  const finished = useRef(false)
  const finishReturn = useEffectEvent(() => {
    const ctx = readChatConnect()
    if (ctx === null || ctx.questionId !== question.id) return
    if (!open) { forgetChatConnect(); return }
    if (finished.current || !manage || connect.kind !== 'catalog' || ctx.kind !== 'catalog') return
    finished.current = true
    forgetChatConnect()
    void catalog(false)
  })
  useEffect(() => { finishReturn() }, [open, manage])

  function connectNow(): void {
    if (connect.kind === 'catalog' && !personal) { void catalog(true); return }
    const address = connect.kind === 'address' ? connect.address : entry?.endpoint
    if (question.chatId === null || address === undefined) return
    // The connect dialog checks the address, signs in and reviews it; its Confirm answers this card.
    rememberChatConnect({
      chatId: question.chatId, questionId: question.id, slug: '', kind: 'address', address,
      ...(personal ? { who: 'me' as const } : {}), ...(connect.kind === 'catalog' ? { listed: true as const } : {}),
    })
    go('connect', { connectKey: '' })
  }

  function notNow(): void {
    if (readChatConnect()?.questionId === question.id) forgetChatConnect()
    onAnswer(NOT_NOW)
  }

  const working = phase.at === 'working' || phase.at === 'leaving'
  // A settled card the dialog connected (it went back to this chat) says what was connected.
  const settled = !open && phase.at === 'idle' && question.answer === CONNECT ? connectedFor(question.id) : null
  // Its buttons leave when the card settles or its own connect lands: if the keyboard was on one, it goes to the
  // settled line (or the card's heading, or this card), never the page. Focus moved elsewhere stays there.
  const buttonsShown = open && phase.at !== 'done'
  useEffect(() => {
    const was = shown.current
    shown.current = buttonsShown
    if (!was || buttonsShown || !inside.current) return
    inside.current = false
    const active = document.activeElement
    if (active !== null && active !== document.body && !rootRef.current?.contains(active)) return
    const heading = rootRef.current?.closest('[data-question]')?.querySelector<HTMLElement>('h3[tabindex="-1"]')
    ;(statusRef.current ?? heading ?? rootRef.current)?.focus()
  }, [buttonsShown])
  return (
    <div ref={rootRef} tabIndex={-1} data-connect={connect.kind} className="mt-3 flex flex-col gap-1.5 text-sm outline-none"
      onFocus={() => { inside.current = true }}
      onBlur={e => { if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) inside.current = false }}>
      {entry !== null && <p className="m-0 text-pretty text-foreground-3">{entry.line}</p>}
      {connect.kind === 'address' && <p className="m-0 text-pretty wrap-anywhere text-foreground-3">{question.question}</p>}
      {host !== null && (
        <p className="m-0 text-muted-foreground">
          {connect.kind === 'catalog' ? 'Sign in at ' : 'Address: '}
          <span className="font-mono text-foreground-2" data-connect-host>{host}</span>
        </p>
      )}
      {/* Fixed words from the proposal, so the agent's own line is never the only thing that says who it's for. Gone once
          settled: the dialog's choice may have changed it, and the tool's page says what it became. */}
      {open && <p className="m-0 text-muted-foreground">Who uses it: <span className="text-foreground-2" data-connect-who>{personal ? 'Only you' : 'Whole team'}</span></p>}
      <p className="m-0 text-muted-foreground">Reads allowed, changes need approval</p>
      {connect.kind === 'address' && <p className="m-0 font-strong text-warning-text">Not a tool Inhouse knows</p>}
      {entry?.seesAsOne === true && !personal && <p className="m-0 text-pretty text-warning-text">{SEES_AS_ONE_LINE}</p>}
      {open && phase.at !== 'done' && (
        <>
          {!manage && <p className="m-0 text-muted-foreground">{demo !== null ? 'In this demo, connect tools from Plugins > Connectors.' : 'Only an Admin can connect tools.'}</p>}
          {unknownKey && <p className="m-0 text-muted-foreground">Inhouse doesn't know this tool any more.</p>}
          <div className="mt-1.5 flex flex-wrap gap-2">
            {manage && !unknownKey && <Button disabled={busy || working} {...(connect.kind === 'address' || personal ? intent(() => preloadPage('connect')) : undefined)} onClick={connectNow}>{phase.at === 'leaving' ? 'Opening the sign-in' : phase.at === 'working' ? 'Connecting' : CONNECT}</Button>}
            <Button variant="soft" disabled={busy || working} onClick={notNow}>{NOT_NOW}</Button>
          </div>
        </>
      )}
      {phase.at === 'note' && (
        <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-2 text-destructive-text">
          <span className="min-w-0 flex-1">{phase.text}</span>
          {phase.open !== null && (
            <Button variant="outline" size="sm" onClick={() => { const o = phase.open; if (o === 'connect') go('connect', { connectKey: '' }); else if (o !== null) openTool(o.tool) }}>
              {phase.open === 'connect' ? 'Add a connector' : `Open ${name}`}
            </Button>
          )}
        </div>
      )}
      {settled !== null && (
        <div data-connected className="mt-1.5 flex flex-wrap items-center gap-2">
          <span ref={statusRef} tabIndex={-1} className="min-w-0 flex-1 font-strong text-foreground-2 outline-none" role="status">{connectedSummary(settled.counts, settled.name)}</span>
          <Button variant="outline" size="sm" onClick={() => openTool(settled.id)}>Open {settled.name}</Button>
        </div>
      )}
      {phase.at === 'done' && (
        <div data-connected className="mt-1.5 flex flex-wrap items-center gap-2">
          <span ref={statusRef} tabIndex={-1} className="min-w-0 flex-1 font-strong text-foreground-2 outline-none" role="status">{connectedSummary(phase.counts)}</span>
          <Button variant="outline" size="sm" onClick={() => openTool(phase.id)}>Open {phase.name}</Button>
        </div>
      )}
    </div>
  )
}
