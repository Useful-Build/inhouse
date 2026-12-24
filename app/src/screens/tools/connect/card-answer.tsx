// The answer a finished connect gives the chat's card it was opened from (pending.ts `ChatConnect`): Connect, which resumes
// that chat's turn. The card is let go only once it's settled (answered here, or found answered, expired or gone): an
// answer that didn't arrive keeps it, for Try again.
import { useRef, useState } from 'react'
import type { RefObject } from 'react'
import { agent } from '../../../agent'
import { AgentError, type ConnectionDetail } from '../../../agent/types'
import { Button } from '../../../ui'
import { NOT_FOUND } from '../../../../shared/contract/error-codes'
import type { ModeCounts } from './flow'
import { forgetChatConnect, readChatConnect, rememberConnected, type ChatConnect } from './pending'
import { noticeOf } from './words'

type AddressCard = ChatConnect & { kind: 'address' }

/** The chat card this page connects for: an address card's, at the bare page before it has a slug or at the slug it got. */
export function chatConnectHere(connectKey: string): AddressCard | null {
  const c = readChatConnect()
  return c !== null && c.kind === 'address' && c.slug === connectKey ? c : null
}

/** An answer that didn't settle the card here: it was settled already (`over`), or it didn't arrive, and why. */
type Unanswered = { over: true } | { over: false; text: string }

/**
 * `send` answers the card for the connection it asked for, then goes back to its chat; for any other connection, or with
 * no card, it does nothing. None is sent twice at once. `owns`: an answer is on its way, or one's reply was lost, so only
 * the next answer can say where the card is.
 */
export function useCardAnswer(card: RefObject<AddressCard | null>, alive: RefObject<boolean>, openChat: (id: string) => void) {
  const [state, setState] = useState<Unanswered | null>(null)
  const sending = useRef(false)
  const lost = useRef(false)
  const send = (c: ConnectionDetail, counts: ModeCounts): void => {
    const at = card.current
    if (at === null || at.slug !== c.slug || sending.current) return
    sending.current = true
    setState(null)
    const settle = () => {
      card.current = null
      lost.current = false
      // Another card's way back may have been left since (the dialog closed meanwhile): that one stays.
      if (readChatConnect()?.questionId === at.questionId) forgetChatConnect()
    }
    // The page goes straight back to the chat, so the card says what was connected from this.
    rememberConnected({ questionId: at.questionId, id: c.id, name: c.name, counts })
    const answered = () => { settle(); if (alive.current) openChat(at.chatId) }
    agent.answerQuestion(at.questionId, 'Connect').then(
      answered,
      (e: unknown) => {
        console.warn('Inhouse: could not answer the chat card.', e)
        // Settled by now, after an answer from here whose reply was lost: the chat has it.
        if (lost.current && e instanceof AgentError && e.code === 'conflict') { answered(); return }
        const over = e instanceof AgentError && (e.code === 'conflict' || e.code === NOT_FOUND)
        if (over) settle()
        else lost.current = true
        if (alive.current) setState(over ? { over } : { over, text: noticeOf(e, 'confirm').text })
      },
    ).finally(() => { sending.current = false })
  }
  return { state, owns: () => sending.current || lost.current, send }
}

/** On Connected: why the card wasn't answered, with Try again while it still can be. */
export function CardAnswerNote({ state, onRetry }: { state: Unanswered | null; onRetry: () => void }) {
  if (state === null) return null
  if (state.over) return <p role="status" className="mt-3.5 text-sm text-muted-foreground">The task isn't waiting for this any more.</p>
  return (
    <div role="alert" data-chat-answer className="mt-3.5 flex flex-wrap items-center gap-2 text-sm">
      <span className="min-w-0 flex-1 text-pretty text-destructive-text">We couldn't tell the task it's connected. {state.text}</span>
      <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
    </div>
  )
}
