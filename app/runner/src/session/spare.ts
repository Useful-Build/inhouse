// The session's side of a spare (the `SESSION_PRESTART` switch, src/server/spare-start.ts): the root's first message is
// the chat's launch instead of a run, and the session starts the CLI with the SDK's `startup()` on it and waits, idle, for
// the chat's next run. That run's query is the warm one's. A new chat's spare is no resume, so the SDK loads nothing from
// the store; a resumed spare's launch carries the chat's checkpoint (`expect`), and the SDK loads the transcript at
// start-up (before the CLI starts), checked against it as any resume's first load is.
// Until it comes the process holds no run's token: its tool servers connect at start-up under the spare's prestart token
// (the root's, which lets them connect and list, nothing else), and the first turn connects again only a server whose list
// differs now, as a kept process's later turn does; a spare with no prestart token is refused at start-up, and its first
// turn connects every server again under its own token.
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { Launch, RunConfig } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import { canonicalJson } from '../../../shared/protocol/index.ts'
import { launchKey } from './keep.ts'
import type { QueryFn } from './core.ts'

/** The SDK's `startup()` as the session uses it (src/session/main.ts passes the real one). */
export type StartupFn = (params: { options: Options }) => Promise<WarmQueryLike>
export type WarmQueryLike = { query(prompt: string | AsyncIterable<SDKUserMessage>): ReturnType<QueryFn>; close(): void }

/** What the spare's options are built from: its launch as the chat's first run, or a resumed spare's as a resume from its checkpoint. */
export const spareSetup = (launch: Launch, expect: RunConfig['expect']): Launch & Pick<RunConfig, 'resume' | 'expect'> => ({ ...launch, resume: expect !== null, expect })

/**
 * Why the spare's first run can't run on it, or null: it must be on the spare's launch (every field but the turn's own),
 * and a resumed spare's only a resume on the checkpoint its transcript is (the root checked the same, with the protocol).
 */
export function spareRunRefusal(launch: Launch, expect: RunConfig['expect'], config: RunConfig): string | null {
  if (launchKey(launch, 0) !== launchKey(config, 0)) return "a first run on another launch than the spare's"
  if (expect !== null && (!config.resume || canonicalJson(config.expect) !== canonicalJson(expect))) return "a run on another checkpoint than the resumed spare's"
  return null
}

/**
 * The first run's query on the warm CLI. A `startup()` that failed after the run came leaves nothing warm: the run
 * starts its CLI as any first run does (`fresh`), and the failure is logged.
 */
export async function warmQuery(warm: Promise<WarmQueryLike>, prompt: string | AsyncIterable<SDKUserMessage>, fresh: () => ReturnType<QueryFn>, log: (entry: Record<string, unknown>) => void): Promise<ReturnType<QueryFn>> {
  let w: WarmQueryLike
  try {
    w = await warm
  } catch (e) {
    log({ type: 'spare_startup_failed', when: 'run', error: safeError(e) })
    return fresh()
  }
  return w.query(prompt)
}
