// The session's side of a spare (the `SESSION_PRESTART` switch, src/server/spare-start.ts): the root's first message is
// the chat's launch instead of a run, and the session starts the CLI with the SDK's `startup()` on it (never a resume, so
// the SDK loads nothing from the store) and waits, idle, for the chat's first run. That run's query is the warm one's.
// Until it comes the process holds no run's token: its tool servers connect at start-up under the spare's prestart token
// (the root's, which lets them connect and list, nothing else), and the first turn connects again only a server whose list
// differs now, as a kept process's later turn does; a spare with no prestart token is refused at start-up, and its first
// turn connects every server again under its own token.
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { Launch, RunConfig } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import { launchKey } from './keep.ts'
import type { QueryFn } from './core.ts'

/** The SDK's `startup()` as the session uses it (src/session/main.ts passes the real one). */
export type StartupFn = (params: { options: Options }) => Promise<WarmQueryLike>
export type WarmQueryLike = { query(prompt: string | AsyncIterable<SDKUserMessage>): ReturnType<QueryFn>; close(): void }

/** What the spare's options are built from: its launch as the chat's first run (no resume, nothing to expect). */
export const spareSetup = (launch: Launch): Launch & Pick<RunConfig, 'resume' | 'expect'> => ({ ...launch, resume: false, expect: null })

/** The run is on the spare's launch: every field but the turn's own (the root checked the same, with the protocol). */
export const sameLaunch = (launch: Launch, config: RunConfig): boolean => launchKey(launch, 0) === launchKey(config, 0)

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
