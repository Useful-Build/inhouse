// What a turn's start reads for the lines Inhouse adds to the message: the time and Slack lines from the turn's facts,
// and the saved notes (core-start.ts settles whether the notes are due, with the session).
import { composeTurnPrompt } from '../../../shared/contract/runs.ts'
import { PROMPT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import { sha256Hex } from '../../egress/http.ts'
import { NOTES_MAX_CHARS, notesText } from '../../mcp/tools/memory/notes.ts'
import type { SavedNotes } from '../../mcp/tools/memory/notes.ts'
import { TURN_CONTEXT_MAX_CHARS, slackLine, timeLine } from '../../prompt/turn-context.ts'
import type { TurnFacts } from '../../prompt/turn-context.ts'
import { safeError } from '../../safe-error.ts'
import type { Read } from './start-read.ts'

/** `stamp`: the text's hash, so a session is sent the notes again only once they changed. */
interface StartNotes { text: string; stamp: string }
/** `othersRead`: others read the chat, or it couldn't be told. */
interface OwnLines { time: string | null; slack: string | null; notes: StartNotes | null; othersRead: boolean }

/** The notes in what the person's message leaves of the runner's cap; null when they don't fit. */
async function startNotes(saved: SavedNotes, message: Parameters<typeof composeTurnPrompt>[0]): Promise<StartNotes | null> {
  const room = PROMPT_MAX_CHARS - composeTurnPrompt(message).length - TURN_CONTEXT_MAX_CHARS - 4
  const text = notesText(saved, Math.min(NOTES_MAX_CHARS, room))
  return text === null ? null : { text, stamp: await sha256Hex(text) }
}

/** A read that failed is logged and leaves its lines out. */
export async function ownLines(
  turnId: string, reads: { facts: Read<TurnFacts> | null; notes: Read<SavedNotes> | null }, message: Parameters<typeof composeTurnPrompt>[0], now: () => number,
): Promise<OwnLines> {
  const own: OwnLines = { time: null, slack: null, notes: null, othersRead: true }
  if (reads.facts !== null) {
    const facts = await reads.facts()
    if (facts.ok) [own.time, own.slack] = [timeLine(now(), facts.value), slackLine(facts.value.slack)]
    else console.error({ event: 'turn_facts_unread', turnId, error: safeError(facts.error) })
  }
  if (reads.notes !== null) {
    const saved = await reads.notes()
    if (saved.ok) [own.notes, own.othersRead] = [await startNotes(saved.value, message), saved.value.shared]
    else console.error({ event: 'turn_notes_unread', turnId, error: safeError(saved.error) })
  }
  return own
}
