// The demo's check-back: asked for a launch video, the agent starts a render in the invented Brightframe, waits for it
// once, sets a check-back and says when it'll look again; about 2 minutes later the chat opens again by itself and the
// next answer shows the clip. Ways it can fail, written first:
//  1. the first answer's steps don't name the tools the product's step rows name (`check_back` included), or it shows
//     the result at once;
//  2. no turn opens when it's due, or it opens early, or the open chat isn't told its run started (it would never show);
//  3. the check-back turn shows as a message of the person's, live or after a reload, or isn't marked `check_back`;
//  4. its answer isn't a normal answer: no saved files, or another text;
//  5. the person's new message before it's due, or their Stop on the turn that set it, doesn't cancel it (a result twice);
//     a retried send of the same message cancels it; a new message that lands while its turn is still opening doesn't
//     win (the result shows, or a stopped note for a turn the person never saw).
import { describe, expect, it, vi } from 'vitest'
import { serverTurnTitle } from '../../shared/server-turn-text'
import type { RunFrame } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { CHECK_BACK_FIRST, CHECK_BACK_MS, CHECK_BACK_RESULT, CHECK_BACK_STEPS, CHECK_BACK_STEPS_AFTER } = await import('./mock-script')
type Agent = InstanceType<typeof MockAgent>

const CHAT = 'stuck'
const ASK = 'Make a launch video of the Trail Shell Jacket'
let sent = 0
const key = () => `check-back-${String(++sent).padStart(4, '0')}`

/** A fresh demo with its chat loaded (real I/O) before the fake clock starts. */
async function fresh(): Promise<Agent> {
  store.clear()
  const a = new MockAgent()
  await a.getChat(CHAT)
  return a
}

/**
 * Every frame of the chat's runs, as a tab showing the chat gets them: the runs it sends, and those the live notices say
 * started (`runStarted`, the server's `run.started`).
 */
function follow(a: Agent): { frames: RunFrame[]; announced: string[]; follow(runId: string): void } {
  const frames: RunFrame[] = []
  const announced: string[] = []
  const follow = (runId: string) => { a.attach(runId, f => frames.push(f)) }
  a.live({ runStarted: r => { if (r.chatId === CHAT) { announced.push(r.runId); follow(r.runId) } }, caughtUp: () => undefined, filesMarked: () => undefined, trouble: () => undefined })
  return { frames, announced, follow }
}

/** Moves the fake clock `ms` in 100 ms steps. */
async function advance(ms: number) {
  for (let t = 0; t < ms; t += 100) await vi.advanceTimersByTimeAsync(100)
}

const texts = async (a: Agent) => (await a.getChat(CHAT)).messages.flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))

describe('the demo check-back', () => {
  it('says it will look again, then opens the chat by itself about 2 minutes later with the finished clip as a normal answer', async () => {
    const a = await fresh()
    const before = (await a.getChat(CHAT)).messages.length
    vi.useFakeTimers()
    try {
      const f = follow(a)
      const s = await a.send(CHAT, { clientTurnKey: key(), text: ASK, model: 'sonnet' })
      f.follow(s.runId)
      await advance(6_000)
      const first = f.frames.filter(x => 'turnId' in x.event && x.event.turnId === s.turnId).map(x => x.event)
      expect(first.flatMap(e => (e.type === 'step' ? [e.tool] : []))).toEqual(CHECK_BACK_STEPS)
      expect(first.flatMap(e => (e.type === 'part' && e.part.type === 'text' ? [e.part.text] : []))).toEqual([CHECK_BACK_FIRST])
      expect(first.some(e => e.type === 'file')).toBe(false)
      expect(first.at(-1)).toMatchObject({ type: 'turn.finished', outcome: 'done' })

      // Not before it's due.
      await advance(CHECK_BACK_MS - 6_000)
      expect(f.frames.filter(x => x.event.type === 'turn.queued')).toHaveLength(1)
      await advance(10_000)
      const queued = f.frames.flatMap(x => (x.event.type === 'turn.queued' ? [x.event] : []))
      expect(queued).toHaveLength(2)
      const back = queued[1]!
      expect(back.source).toBe('check_back')
      expect(f.announced).toHaveLength(1)
      expect(f.announced[0]).not.toBe(s.runId)
      const later = f.frames.filter(x => 'turnId' in x.event && x.event.turnId === back.turnId).map(x => x.event)
      expect(later.flatMap(e => (e.type === 'step' ? [e.tool] : []))).toEqual(CHECK_BACK_STEPS_AFTER)
      expect(later.flatMap(e => (e.type === 'file' ? [e.name] : []))).toEqual(['brightframe-455835fc45.mp4', 'brightframe-c05b82409c.webm'])
      expect(later.at(-1)).toMatchObject({ type: 'turn.finished', outcome: 'done' })

      // Its steps window says what it was, as the product's does.
      expect((await a.getTrace(back.turnId))?.title).toBe(serverTurnTitle('check_back'))

      // Stored (what a reload reads): the question, the first answer, then the result; nothing for the check-back turn
      // itself, and its files named with its turn.
      const page = await a.getChat(CHAT)
      const added = page.messages.filter(m => m.turnId === s.turnId || m.turnId === back.turnId)
      expect(page.messages.length).toBe(before + 3)
      expect(added.map(m => [m.turnId === s.turnId ? 'ask' : 'back', m.role])).toEqual([['back', 'agent'], ['ask', 'agent'], ['ask', 'user']])
      expect(added[0]).toMatchObject({ part: { type: 'text', text: CHECK_BACK_RESULT } })
      expect(page.files.filter(x => x.turnId === back.turnId).map(x => x.name)).toEqual(['brightframe-455835fc45.mp4', 'brightframe-c05b82409c.webm'])

      // It opens once: nothing more comes.
      await advance(3 * CHECK_BACK_MS)
      expect(f.frames.filter(x => x.event.type === 'turn.queued')).toHaveLength(2)
    } finally { vi.useRealTimers() }
  })

  it("the person's new message before it's due cancels it; a retried send of the same message doesn't", async () => {
    for (const how of ['new message', 'retried send'] as const) {
      const a = await fresh()
      vi.useFakeTimers()
      try {
        const input = { clientTurnKey: key(), text: ASK, model: 'sonnet' }
        await a.send(CHAT, input)
        await advance(6_000)
        if (how === 'new message') await a.send(CHAT, { clientTurnKey: key(), text: 'Thanks', model: 'sonnet' })
        else await a.send(CHAT, input)
        await advance(CHECK_BACK_MS + 10_000)
        expect((await texts(a)).includes(CHECK_BACK_RESULT), how).toBe(how === 'retried send')
      } finally { vi.useRealTimers() }
    }
  })

  it("a new message that lands while the check-back's turn is still opening wins: that turn never opens, nothing shows for it", async () => {
    const a = await fresh()
    vi.useFakeTimers()
    try {
      const f = follow(a)
      const s = await a.send(CHAT, { clientTurnKey: key(), text: ASK, model: 'sonnet' })
      f.follow(s.runId)
      await advance(6_000)
      // To the moment the check-back's turn is queued, then send while it opens.
      const queuedBack = () => f.frames.flatMap(x => (x.event.type === 'turn.queued' && x.event.source === 'check_back' ? [x.event] : []))
      for (let t = 0; queuedBack().length === 0 && t < CHECK_BACK_MS + 10_000; t += 100) await vi.advanceTimersByTimeAsync(100)
      const back = queuedBack()[0]!
      const thanks = await a.send(CHAT, { clientTurnKey: key(), text: 'Thanks', model: 'sonnet' })
      await advance(10_000)
      const backEvents = f.frames.filter(x => 'turnId' in x.event && x.event.turnId === back.turnId).map(x => x.event.type)
      expect(backEvents).toEqual(['turn.queued', 'turn.cancelled'])
      expect(f.frames.some(x => x.event.type === 'turn.cancelled' && x.event.turnId === back.turnId && x.event.why === 'removed')).toBe(true)
      expect(f.frames.some(x => x.event.type === 'turn.finished' && x.event.turnId === thanks.turnId)).toBe(true)
      expect(await texts(a)).not.toContain(CHECK_BACK_RESULT)
    } finally { vi.useRealTimers() }
  })

  it('Stop on the turn that sets it cancels it: nothing opens later', async () => {
    const a = await fresh()
    vi.useFakeTimers()
    try {
      const f = follow(a)
      const s = await a.send(CHAT, { clientTurnKey: key(), text: ASK, model: 'sonnet' })
      f.follow(s.runId)
      await advance(3_000)
      await a.stop(s.turnId)
      await advance(CHECK_BACK_MS + 10_000)
      expect(f.frames.filter(x => x.event.type === 'turn.queued')).toHaveLength(1)
      expect(f.announced).toEqual([])
      expect(await texts(a)).not.toContain(CHECK_BACK_RESULT)
    } finally { vi.useRealTimers() }
  })
})
