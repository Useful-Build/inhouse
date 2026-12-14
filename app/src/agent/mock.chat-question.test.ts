// The demo agent asks a question in a chat, as the product's does (a `question` part), and answering it settles it. Ways it can fail:
//  1. "Ask me ..." makes no question part, or the part names a question the Approvals list doesn't hold;
//  2. the question stays open once answered, or a second answer isn't refused with the question as it is now;
//  3. it shows where the demo shows no actions (the other scenarios): an answer there would find nothing;
//  4. a seeded question changes, or a question is asked unprompted (the seeded chats are visual baselines);
//  5. a reload loses a question asked in a chat: its card can't say what was answered, or an open one stops waiting.
import { describe, expect, it, vi } from 'vitest'
import { QuestionIdSchema } from '../../shared/contract/questions'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { buildScript } = await import('./mock-script')
import type { ScriptHost } from './mock-script'
const fresh = () => { store.clear(); return new MockAgent() }
type Agent = InstanceType<typeof MockAgent>
const ASK = 'Ask me before you post the stock summary.'
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)

/** The chat's seeded question (its thread part says how it ended once answered): not one an ask made. */
const SEEDED = 'q_demoWholesaleHeadsUp00'
let sent = 0
/** Sends the ask and lets the demo turn run to its end; the question parts its asks made, oldest first. */
const asked = async (a: Agent) => {
  await a.getChat('order-tags') // loads the chat's stores (real I/O) before the fake clock starts
  vi.useFakeTimers()
  try {
    await a.send('order-tags', { clientTurnKey: `ask-turn-${String(++sent).padStart(4, '0')}`, text: ASK, model: 'sonnet' })
    await vi.advanceTimersByTimeAsync(120_000)
  } finally { vi.useRealTimers() }
  return (await a.getChat('order-tags')).messages.flatMap(m => (m.role === 'agent' && m.part.type === 'question' && m.part.questionId !== SEEDED ? [m.part.questionId] : []))
}

describe('the demo agent asks a question in a chat', () => {
  it('emits a question part, and the question is open on the Approvals list', async () => {
    const a = fresh()
    const ids = await asked(a)
    expect(ids).toHaveLength(1)
    expect(QuestionIdSchema.safeParse(ids[0]).success).toBe(true)
    expect((await a.questions()).find(q => q.id === ids[0])).toMatchObject({ state: 'open', chatId: 'order-tags', options: ['Post it in #ops-alerts', 'Keep it in this task'] })
  })

  it('answering it settles it; a second answer is a conflict holding the answered question', async () => {
    const a = fresh()
    const [id] = await asked(a)
    // Its own bell notice, as the server's: unread and waiting on this person until it's answered, then read, waiting on no one.
    const bell = () => a.listNotifications().find(n => n.id === `qw_${id}`)
    expect(bell()).toMatchObject({ text: 'A question is waiting', unread: true, waiting: true, link: { to: 'page', page: 'approvals' } })
    expect(await a.answerQuestion(id!, 'Keep it in this task')).toMatchObject({ id, state: 'answered', answer: 'Keep it in this task' })
    expect(bell()).toMatchObject({ unread: false })
    expect(bell()?.waiting).toBeUndefined()
    expect((await a.questions()).some(q => q.id === id)).toBe(false)
    expect(await errorOf(a.answerQuestion(id!, 'Post it in #ops-alerts'))).toMatchObject({ code: 'conflict', current: { id, state: 'answered', answer: 'Keep it in this task' } })
  })

  // The server resumes the chat with the answer (questions/flow.ts): the demo does too, so the chat's line carries on into a
  // turn and its reply, never waiting on nothing. Ways it could break: no turn follows; the turn shows as a message the
  // person sent (an empty bubble); its reply isn't what the answer chose.
  it('an answer resumes the chat: a turn from the question, no message of the person\'s, and the reply to what they chose', async () => {
    const a = fresh()
    const [id] = await asked(a)
    const before = new Set((await a.getChat('order-tags')).messages.map(m => m.id))
    vi.useFakeTimers()
    try {
      await a.answerQuestion(id!, 'Keep it in this task')
      await vi.advanceTimersByTimeAsync(30_000)
    } finally { vi.useRealTimers() }
    const after = (await a.getChat('order-tags')).messages.filter(m => !before.has(m.id))
    expect(after.map(m => (m.role === 'agent' && m.part.type === 'text' ? m.part.text : m.role))).toEqual(["Got it. I'll keep the stock summary here in this task."])
  })

  it('refuses an answer that is not one of its options, and the question stays open', async () => {
    const a = fresh()
    const [id] = await asked(a)
    expect(await errorOf(a.answerQuestion(id!, 'Something else'))).toMatchObject({ code: 'invalid' })
    expect((await a.questions()).find(q => q.id === id)?.state).toBe('open')
  })

  it('asks again for each ask, with its own id', async () => {
    const a = fresh()
    await asked(a)
    expect(new Set(await asked(a)).size).toBe(2)
  })

  it('a reload keeps the questions asked in chats: an answered one reads by its id with the answer, an open one still waits, a new ask takes a new id', async () => {
    const a = fresh()
    const [answered] = await asked(a)
    const [open] = await asked(a)
    await a.answerQuestion(answered!, 'Keep it in this task')
    expect(await a.settledQuestion(open!)).toBeNull()
    // The reload: a new client over the same saved state.
    const b = new MockAgent()
    expect(await b.settledQuestion(answered!)).toMatchObject({ id: answered, state: 'answered', answer: 'Keep it in this task', answeredBy: b.me()!.memberId })
    expect((await b.questions()).map(q => q.id).filter(id => id === answered || id === open)).toEqual([open])
    expect(await b.settledQuestion(open!)).toBeNull()
    const again = (await asked(b)).at(-1)
    expect([answered, open]).not.toContain(again)
    expect(await b.answerQuestion(open!, 'Post it in #ops-alerts')).toMatchObject({ id: open, state: 'answered' })
  })

  it("the order-tags chat holds its seeded question's part, so its thread says how the question ended", async () => {
    const parts = (await fresh().getChat('order-tags')).messages.flatMap(m => (m.role === 'agent' && m.part.type === 'question' ? [m.part.questionId] : []))
    expect(parts).toEqual([SEEDED])
  })

  it('asks nothing unprompted: the seeded questions are the same two', async () => {
    expect((await fresh().questions()).map(q => q.id)).toEqual(['q_demoWholesaleHeadsUp00', 'q_demoMorningStuckOrders'])
  })

  it('is planned only where the demo shows the agent\'s actions', () => {
    const plan = (scenario: string) => {
      const a = fresh()
      const priv = a as unknown as { state: ScriptHost['state'] }
      const host = { demo: { scenario }, get state() { return priv.state }, startedAt: 0, runInfo: new Map(), k: { chats: a.k.chats, tools: a.read().tools, traceKey: a.k.traceKey, meName: () => 'Sam Mercer', changeSkill: () => {} }, read: () => a.read(), commit: () => true } as unknown as ScriptHost
      return buildScript(host, ASK, 'c1').parts.map(p => p.type)
    }
    expect(plan('Normal')).toEqual(['text', 'question'])
    expect(plan('Cap reached')).not.toContain('question')
  })
})
