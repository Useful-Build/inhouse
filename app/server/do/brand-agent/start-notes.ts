// The saved notes as a turn's start sends them (core-start.ts settles whether they are due).
import { composeTurnPrompt } from '../../../shared/contract/runs.ts'
import { PROMPT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import { sha256Hex } from '../../egress/http.ts'
import { NOTES_MAX_CHARS, notesText } from '../../mcp/tools/memory/notes.ts'
import type { SavedNotes } from '../../mcp/tools/memory/notes.ts'
import { TURN_CONTEXT_MAX_CHARS } from '../../prompt/turn-context.ts'

/** `stamp`: the text's hash, so a session is sent the notes again only once they changed. */
export interface StartNotes { text: string; stamp: string }

/** The notes in what the person's message leaves of the runner's cap; null when they don't fit. */
export async function startNotes(saved: SavedNotes, message: Parameters<typeof composeTurnPrompt>[0]): Promise<StartNotes | null> {
  const room = PROMPT_MAX_CHARS - composeTurnPrompt(message).length - TURN_CONTEXT_MAX_CHARS - 4
  const text = notesText(saved, Math.min(NOTES_MAX_CHARS, room))
  return text === null ? null : { text, stamp: await sha256Hex(text) }
}
