// Long chats on the sandbox deploy, with the scripted model (no cost): does a chat stay usable as its stored session
// grows, and how do a turn's start and save grow with it?
//  - The soak builds 20 chats of 25 long answers each (`speed-long-answer`, 20 stored messages a turn), sent as the speed
//    bench builds its long chat: 8 at a time, queued. It used to fail about once in 300 turns, always at turn 17 or 18.
//    Every chat must end with all 25 turns `done`.
//  - The growth run sends 200 one-line turns (`hello`) into one chat, 8 at a time, and prints the timing record of each,
//    so start and save time read against the number of stored turns (10, 50, 100, 200).
// Each turn prints ONE JSON line (`longChat: 1`): numbers and codes from its timing record, never text, names or ids. It
// runs ONLY when named, like the job soak:
//   gh workflow run sandbox-test-deploy -R Useful-Build/inhouse --ref main -f pr=<N> -f sha=<head> -f full=true -f only="api/long-chat-soak.spec.ts"
// It reads the workflow's `only` list (the step's ONLY environment) for its own name, and skips everywhere else.
//
// It would fail if: a turn ends other than `done` (its line says how: the record's outcome, reason, SDK end, store calls
// and how the session process ended), or a batch doesn't end within its time.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { createChat, send, Tab } from './chat-kit.ts'
import type { Sent } from './chat-kit.ts'
import { actor } from './kit.ts'

const SELF = 'api/long-chat-soak.spec.ts'
const asked = (process.env.ONLY ?? '').split(/\s+/).includes(SELF)
const NOT_ASKED = `the long-chat soak runs only when named: sandbox-test-deploy -f full=true -f only="${SELF}"`
const dana = actor('memberA')
const MINUTE = 60_000
/** Turns sent at once: a chat queues at most 10, so 8 leaves room (the speed bench's batch). */
const BATCH = 8

type Ended = { type: string; turnId: string; outcome?: unknown; reason?: unknown; why?: unknown; timing?: unknown }

/** Every finite number in `value` as `<path>` keys; arrays by position. Lists of calls are counted, not spread. */
function numbers(value: unknown, path: string, out: Record<string, number | string>): void {
  if (typeof value === 'number' && Number.isFinite(value)) out[path] = value
  else if (typeof value === 'string' && /^[a-z_]{1,40}$/.test(value)) out[path] = value
  else if (Array.isArray(value)) out[`${path}.n`] = value.length
  else if (typeof value === 'object' && value !== null) for (const [k, v] of Object.entries(value)) numbers(v, path === '' ? k : `${path}.${k}`, out)
}

/** A turn's line: its place in the chat, how it ended and its record's numbers and codes (the SDK end and store calls whole). */
function lineOf(run: string, chat: number, turn: number, e: Ended | undefined): Record<string, unknown> {
  const found: Record<string, number | string> = {}
  if (e?.timing !== undefined) numbers(e.timing, 'record', found)
  const container = (e?.timing as { container?: { sdk_end?: unknown; store?: unknown; exit?: unknown } } | undefined)?.container
  return {
    longChat: 1, run, chat, turn,
    end: e === undefined ? 'none' : e.type === 'turn.cancelled' ? `cancelled:${String(e.why)}` : String(e.outcome),
    reason: e?.reason ?? null,
    ...(e?.outcome !== 'done' && container !== undefined ? { sdk_end: container.sdk_end ?? null, store: container.store ?? null, exit: container.exit ?? null } : {}),
    ...found,
  }
}

/**
 * Sends `turns` turns of `play` into a new chat, `BATCH` at a time, waits for each batch to end and prints a line per turn.
 * Returns how many turns ended other than `done` (the chat stops at its first such batch).
 */
async function buildChat(request: APIRequestContext, run: string, chat: number, turns: number, play: string, batchTimeout: number): Promise<number> {
  const chatId = await createChat(request, dana, undefined, `Long chat ${run} ${chat}`)
  for (let done = 0; done < turns; done += BATCH) {
    const tab = await Tab.open(dana)
    try {
      const sent: Sent[] = []
      for (let i = 0; i < Math.min(BATCH, turns - done); i++) sent.push(await send(request, dana, chatId, `scenario:${play} a line for the long-chat soak`))
      for (const runId of new Set(sent.map(s => s.runId))) tab.attach(runId, 0)
      const endOf = (turnId: string) => tab.frames().map(f => f.event as Ended).find(e => (e.type === 'turn.finished' || e.type === 'turn.cancelled') && e.turnId === turnId)
      const settled = () => sent.every(s => endOf(s.turnId) !== undefined) || sent.some(s => { const e = endOf(s.turnId); return e !== undefined && e.outcome !== 'done' })
      let timedOut = false
      await tab.until(settled, `turns ${done + 1} to ${done + sent.length} to end`, batchTimeout).catch(() => { timedOut = true })
      const bad = sent.filter(s => endOf(s.turnId)?.outcome !== 'done').length
      sent.forEach((s, i) => console.log(JSON.stringify(lineOf(run, chat, done + i + 1, endOf(s.turnId)))))
      if (timedOut) console.log(JSON.stringify({ longChat: 1, run, chat, timedOut: `turns ${done + 1} to ${done + sent.length}` }))
      if (bad > 0) return bad
    } finally { tab.close() }
  }
  return 0
}

test.describe.configure({ mode: 'serial' })

test('20 chats of 25 long answers each end every turn done', async ({ request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(110 * MINUTE)
  const failed: { chat: number; turns: number }[] = []
  for (let chat = 1; chat <= 20; chat++) {
    const bad = await buildChat(request, 'soak', chat, 25, 'speed-long-answer', 5 * MINUTE)
    if (bad > 0) failed.push({ chat, turns: bad })
  }
  console.log(JSON.stringify({ longChat: 1, run: 'soak', chats: 20, failed }))
  expect(failed, 'every chat ended all 25 turns done').toEqual([])
})

test('a chat grown to 200 turns ends every turn done, with its start and save printed per turn', async ({ request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(80 * MINUTE)
  expect(await buildChat(request, 'growth', 1, 200, 'hello', 10 * MINUTE), 'every turn ended done').toBe(0)
})
