// What a turn's start reads for the lines Inhouse adds to the message: the time and Slack lines from the turn's facts,
// and the saved notes (core-start.ts settles whether the notes are due, with the session).
import { composeTurnPrompt } from '../../../shared/contract/runs.ts'
import { PROMPT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import { sha256Hex } from '../../egress/http.ts'
import { NOTES_MAX_CHARS, notesText } from '../../mcp/tools/memory/notes.ts'
import type { SavedNotes } from '../../mcp/tools/memory/notes.ts'
import { STOPPED_BESIDE_LINE, TURN_CONTEXT_MAX_CHARS, notSavedLine, restartLine, slackLine, timeLine, turnContext, utcTimeLine } from '../../prompt/turn-context.ts'
import type { TurnFacts } from '../../prompt/turn-context.ts'
import { safeError } from '../../safe-error.ts'
import type { TurnRow } from './core-shared.ts'
import type { lastRefused } from './run-start.ts'
import type { Read } from './start-read.ts'

/** `stamp`: the text's hash, so a session is sent the notes again only once they changed. */
interface StartNotes { text: string; stamp: string }
interface OwnLines {
  /** The turn's own lines, as they are when asked for; `restarted`: the chat's session began again. */
  context: (restarted: boolean) => string
  /** The notes, unless the session holds them (`held`) or they don't fit beside what the start must tell (`owed`): a later message carries them. */
  notesDue: (held: string | null, owed: string) => StartNotes | null
}

/** The notes in what the person's message leaves of the runner's cap; null when they don't fit. */
async function startNotes(saved: SavedNotes, message: Parameters<typeof composeTurnPrompt>[0]): Promise<StartNotes | null> {
  const room = PROMPT_MAX_CHARS - composeTurnPrompt(message).length - TURN_CONTEXT_MAX_CHARS - 4
  const text = notesText(saved, Math.min(NOTES_MAX_CHARS, room))
  return text === null ? null : { text, stamp: await sha256Hex(text) }
}

/** A read that failed is logged and leaves its lines out. `stoppedBeside`: asked each time the lines are, so a Stop during the reads counts. */
export async function ownLines(
  { turn_id: turnId, chat_id: chatId }: Pick<TurnRow, 'turn_id' | 'chat_id'>, reads: { facts: Read<TurnFacts> | null; notes: Read<SavedNotes> | null },
  message: Parameters<typeof composeTurnPrompt>[0], refused: () => ReturnType<typeof lastRefused>, now: () => number, stoppedBeside: () => boolean,
): Promise<OwnLines> {
  let time: string | null = null, slack: string | null = null, notes: StartNotes | null = null
  // Others read the chat, or it couldn't be told.
  let othersRead = true
  if (reads.facts !== null) {
    const facts = await reads.facts()
    if (facts.ok) [time, slack] = [timeLine(now(), facts.value), slackLine(facts.value.slack)]
    else console.error({ event: 'turn_facts_unread', turnId, error: safeError(facts.error) })
  }
  if (reads.notes !== null) {
    const saved = await reads.notes()
    if (saved.ok) [notes, othersRead] = [await startNotes(saved.value, message), saved.value.shared]
    else console.error({ event: 'turn_notes_unread', turnId, error: safeError(saved.error) })
  }
  const context = (restarted: boolean) => {
    const { files, more } = refused()
    return turnContext([time ?? utcTimeLine(now()), slack, restarted ? restartLine(chatId, othersRead) : null, notSavedLine(files, more), stoppedBeside() ? STOPPED_BESIDE_LINE : null])
  }
  const fits = (text: string) => composeTurnPrompt({ ...message, context: text }).length <= PROMPT_MAX_CHARS
  return { context, notesDue: (held, owed) => (notes !== null && notes.stamp !== held && fits(`${notes.text}\n${context(true)}${owed}`) ? notes : null) }
}
