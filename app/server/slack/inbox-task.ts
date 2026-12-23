// The deliveries nobody finished: Slack was down, a deploy cut a worker off, or the task was busy. Every minute each is
// dealt with again, and after ten whoever asked is told to ask again.
import type { TaskHandler } from '../do/brand-agent/scheduler.ts'
import { withSeed } from '../do/brand-agent/scheduler.ts'
import { safeError } from '../safe-error.ts'
import { dealWith, giveUp } from './deliveries.ts'
import { inboxDeps } from './inbox.ts'
import type { InboxDeps } from './inbox.ts'

export const SLACK_INBOX_ID = 'slack-inbox'
const EVERY_MS = 60_000
export const GIVE_UP_MS = 10 * 60_000

export async function sweepInbox(d: InboxDeps): Promise<void> {
  for (const { key, receivedAtMs } of await d.store.left(d.now())) await (d.now() - receivedAtMs > GIVE_UP_MS ? giveUp : dealWith)(d, key)
}

const run: TaskHandler = async (_task, ctx) => {
  ctx.scheduler.schedule({ id: SLACK_INBOX_ID, kind: SLACK_INBOX_ID, dueAtMs: ctx.nowMs + EVERY_MS })
  // Beside the scheduler, which runs one task at a time. Each delivery is claimed, so a slow pass and the next don't meet.
  ctx.waitUntil(sweepInbox(inboxDeps(ctx.env, `slack-inbox-${crypto.randomUUID()}`)).catch((err: unknown) => console.error({ event: 'slack_inbox_failed', error: safeError(err) })))
  return { done: true }
}
export const slackInbox: TaskHandler = withSeed(run, { id: SLACK_INBOX_ID })
