// AgentCore, between its state (core-state.ts) and its starts (core-start.ts): what a send is judged by before it goes in.
import { withdrawReplaced } from '../../outbox/replaced.ts'
import { DELIVER_KIND, deliverTaskId } from './asks.ts'
import { sweepBy } from './authority.ts'
import { owe } from './called-off.ts'
import { QUEUE_MAX_BRAND, QUEUE_MAX_CHAT, QUEUE_MAX_MEMBER, refuse } from './core-shared.ts'
import type { Extra, TurnRow } from './core-shared.ts'
import { AgentCoreState } from './core-state.ts'
import { moveToDefault } from './model-check.ts'
import type { Refusal, SubmitTurn } from './ports.ts'
import { reservedByOther } from './prestart-hold.ts'

export abstract class AgentCoreAdmit extends AgentCoreState {
  /**
   * A turn stored on a mode that is gone (it waited in the queue or on a question, or its routine's slot was made before)
   * starts on the chat's default instead: the turn as it is now, or null when it may not start. Only what it runs on
   * changes, never the request it answers: a caller that sends that again must still match its hash.
   */
  protected async offRetiredMode(t: TurnRow): Promise<TurnRow | null> {
    const to = await this.d.defaultSettings(t.chat_id)
    const now = this.current(t.turn_id, t.gen, 'starting')
    if (now === null) return null
    if ('refused' in to) {
      this.failUnstarted(now, { outcome: 'failed', reason: 'model_off' })
      return null
    }
    moveToDefault(this.sql, t.turn_id, to)
    return this.turn(t.turn_id)
  }

  /** An answer's resume not yet running goes first (`advance`): a person's message (even `now`) or their fix queues behind it. */
  protected answering(chatId: string, extra?: Extra): boolean {
    return extra?.resume === undefined && this.count("chat_id = ? AND resume_json IS NOT NULL AND state IN ('queued', 'starting')", chatId) > 0
  }

  /**
   * Why this turn can't go into its chat now, or null. One synchronous step; the admission asks it in its own. `tookBack`: it
   * passed already and the cards it replaces are gone, so only a person or a chat that is gone still refuses it. Whatever
   * else came up since finds it as it finds a turn sent just before: queued.
   */
  protected admitRefusal(t: SubmitTurn, extra?: Extra, tookBack = false): Refusal | null {
    const member = t.by.memberId
    if (this.sql.exec("SELECT 1 FROM authority WHERE kind = 'member' AND id = ?", member).toArray().length > 0) {
      // A re-invited member keeps their id and nothing tells the object: the sweep checks D1 now (authority.ts).
      sweepBy(this.sql, this.d.scheduler, this.d.now())
      return refuse('forbidden', 'removed')
    }
    // A deleted chat is not found, as route 29 answers it from D1 (that read may predate the delete).
    if (this.sql.exec('SELECT 1 FROM chat_deletion WHERE chat_id = ? AND deleted = 1', t.chatId).toArray().length > 0) return refuse('not_found')
    const cs = this.chatState(t.chatId)
    // Another person's chat, or a new chat's id another person's page holds (prestart-hold.ts), is not found.
    const another = cs ? cs.owner_id !== member : reservedByOther(this.sql, t.chatId, member, this.d.now())
    if (tookBack) return another ? refuse('not_found') : null
    if (this.paused()) return refuse('forbidden', 'paused')
    if (this.draining_()) return refuse('unavailable', 'draining')
    if (another) return refuse('not_found')
    if (cs?.session === 'damaged') return refuse('conflict', 'session_damaged')
    // Only the resume of the question the chat waits on passes a waiting chat.
    if (cs?.session === 'waiting' && !(extra?.resume !== undefined && this.waitingOf(cs)?.questionId === extra.resume.questionId)) {
      return refuse('conflict', 'waiting_answer')
    }
    // The server's own turns come back by themselves (`RETRY_REFUSALS`, the job engine).
    if (this.answering(t.chatId, extra) && extra !== undefined && extra.source !== 'fix') return refuse('conflict', 'waiting_answer')
    if (cs?.provider !== undefined && cs.provider !== null && cs.provider !== 'anthropic') return refuse('conflict', 'provider_changed')
    // Never an answer's resume (one per waiting chat): what fills the queue may be the messages waiting behind it.
    if (extra?.resume === undefined && (this.count("chat_id = ? AND state = 'queued'", t.chatId) >= QUEUE_MAX_CHAT
      || this.count("owner_id = ? AND state = 'queued'", member) >= QUEUE_MAX_MEMBER
      || this.count("state = 'queued'") >= QUEUE_MAX_BRAND)) return refuse('rate_limited', 'queue_full')
    return null
  }

  /**
   * The question `turnId` is part of, as the chat shows it: the person's turn and what came under it (its changes' results,
   * its answers, its check-backs) up to their next message. Those are the turns a send in its place replaces; a later
   * question's cards stay on the screen, so they stay. A turn this object never ran (a chat put back from a backup) stands
   * alone. Null: the turn is another chat's or another person's.
   */
  private replacedTurns(chatId: string, memberId: string, turnId: string): string[] | null {
    const at = this.turn(turnId)
    if (at === null) return [turnId]
    if (at.chat_id !== chatId || at.owner_id !== memberId) return null
    const turns = this.sql.exec<{ turn_id: string; source: string | null }>('SELECT turn_id, source FROM turns WHERE chat_id = ? ORDER BY rowid', chatId).toArray()
    const asks = turns.map(t => t.source === null || t.source === 'person' || t.source === 'fix')
    const i = turns.findIndex(t => t.turn_id === turnId)
    const next = asks.indexOf(true, i + 1)
    return turns.slice(Math.max(0, asks.lastIndexOf(true, i)), next < 0 ? undefined : next).map(t => t.turn_id)
  }

  /** Takes back the cards still waiting of the question this send replaces (outbox/replaced.ts), has the chat's cards read again, and owes the chat's next turn a word of each (asks.ts `owedLine`). Answers whether there were any. */
  protected async withdrawReplacedCards(t: SubmitTurn, turnId: string): Promise<Refusal | { tookBack: boolean }> {
    const turnIds = this.replacedTurns(t.chatId, t.by.memberId, turnId)
    if (turnIds === null) return refuse('not_found')
    const asked = this.sql.exec<{ action_id: string }>('SELECT DISTINCT action_id FROM ask_parts WHERE turn_id IN (SELECT value FROM json_each(?))', JSON.stringify(turnIds)).toArray().map(r => r.action_id)
    const now = this.d.now()
    const gone = await withdrawReplaced(this.d.db, { chatId: t.chatId, memberId: t.by.memberId, turnIds, asked }, { nowMs: now, requestId: t.requestId ?? t.input.clientTurnKey })
    for (const id of gone) {
      owe(this.sql, t.chatId, id, now)
      this.d.scheduler.schedule({ id: deliverTaskId(id), kind: DELIVER_KIND, dueAtMs: now })
    }
    return { tookBack: gone.length > 0 }
  }
}
