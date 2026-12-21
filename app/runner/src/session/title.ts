// A new chat's short title: one Messages call on the run's side model, sent to the root's loopback proxy like the CLI's
// own calls, so the Worker's model gate admits it, prices it on the turn and traces it with the same scrubbing. The
// answer goes to the Worker as it came, cut to the event's cap; the Worker cleans it and keeps it only while the chat
// has no title of the person's own. Raw fetch, not the Anthropic SDK: the runner has no SDK dependency, and the call
// is one fixed request to the proxy (Messages API, read 2026-12-09: platform.claude.com/docs/en/api/messages/create).
import { TITLE_SYSTEM } from '../../../shared/chat-title.ts'
import { TITLE_TEXT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import type { Fetch } from '../store/adapter.ts'

/** Room for a few words and the model's thinking, which counts toward the cap even at low effort. */
export const TITLE_MAX_TOKENS = 1_024
/** How long the call may take before the chat keeps its first message as its title. */
export const TITLE_TIMEOUT_MS = 15_000
/**
 * How long the run's end waits for the title once the turn has its result: the chat shows as answering until the run
 * ends, so a slow title call never holds it (or the runner's slot) longer. Cut, the chat keeps its first message.
 */
export const TITLE_GRACE_MS = 2_000

/** The call didn't give a title: `code` is the proxy's status, `empty` for an answer with no text, or `unfinished` for one that was cut. */
export class TitleUnanswered extends Error {
  readonly code: string
  constructor(code: string) {
    super(`no title (${code})`)
    this.name = 'TitleUnanswered'
    this.code = code
  }
}

/** The side model's title for `message`, trimmed and cut to `TITLE_TEXT_MAX_CHARS`. Throws when there is none. */
export async function askTitle(io: { fetch: Fetch; proxyUrl: string }, model: string, message: string, signal: AbortSignal): Promise<string> {
  const res = await io.fetch(`${io.proxyUrl}/model/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model,
      max_tokens: TITLE_MAX_TOKENS,
      // No `thinking` key: the side model falls back to the turn's model when Haiku is switched off, and some models
      // refuse `disabled`. Low effort keeps the thinking short on every one.
      output_config: { effort: 'low' },
      system: TITLE_SYSTEM,
      messages: [{ role: 'user', content: `<message>\n${message}\n</message>` }],
    }),
    signal,
  })
  if (!res.ok) {
    await res.body?.cancel()
    throw new TitleUnanswered(String(res.status))
  }
  const body = (await res.json()) as { content?: unknown; stop_reason?: unknown }
  const blocks = Array.isArray(body.content) ? (body.content as { type?: unknown; text?: unknown }[]) : []
  const text = blocks.flatMap((b) => (b?.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('').trim()
  if (text === '') throw new TitleUnanswered('empty')
  if (body.stop_reason !== 'end_turn') throw new TitleUnanswered('unfinished')
  return text.slice(0, TITLE_TEXT_MAX_CHARS)
}
