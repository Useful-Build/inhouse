// The demo agent asks to delete a Library file with a card, as the product's does (`library_delete`), and only the
// person's Delete removes it. Ways it can fail:
//  1. a delete ask makes no card, or the card lists something other than the sample price list as the Library shows it;
//  2. the file leaves the demo's Library before the person's Delete (on the ask), on Keep, or on words of their own;
//  3. Delete doesn't remove it, removes another file, or the agent's next line doesn't say what happened;
//  4. a question about how to delete, or a plain Library ask, takes the delete script; once the file is gone, or where
//     the demo shows no questions, a card is asked anyway.
import { describe, expect, it, vi } from 'vitest'
import { QuestionSchema } from '../../shared/contract/questions'
import { stepLabel } from '../../shared/step-label'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { SAMPLE_PRICE_LIST, isLibraryDeleteAsk, libraryDeleteScript } = await import('./mock-script')
const { pendingDelete, pendingDeleteIds } = await import('./mock-pending-question')
const fresh = () => { store.clear(); return new MockAgent() }
type Agent = InstanceType<typeof MockAgent>
const ASK = 'Delete the price list from the Library.'
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)
const inLibrary = (a: Agent, id: string) => a.listFiles().some(f => f.id === id)

let sent = 0
/** Sends `text` to the order-tags chat and lets the demo turn run to its end; the chat's messages after it. */
async function send(a: Agent, text: string) {
  await a.getChat('order-tags') // loads the chat's stores (real I/O) before the fake clock starts
  const before = new Set((await a.getChat('order-tags')).messages.map(m => m.id))
  vi.useFakeTimers()
  try {
    await a.send('order-tags', { clientTurnKey: `del-turn-${String(++sent).padStart(4, '0')}`, text, model: 'sonnet' })
    await vi.advanceTimersByTimeAsync(120_000)
  } finally { vi.useRealTimers() }
  return (await a.getChat('order-tags')).messages.filter(m => !before.has(m.id))
}
const questionIds = (ms: Awaited<ReturnType<typeof send>>) => ms.flatMap(m => (m.role === 'agent' && m.part.type === 'question' ? [m.part.questionId] : []))
const textsOf = (ms: Awaited<ReturnType<typeof send>>) => ms.flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))

describe('the demo agent asks before it deletes a Library file', () => {
  it('a delete ask shows one card listing the sample price list as the Library has it, and deletes nothing yet (failures 1 and 2)', async () => {
    const a = fresh()
    const file = a.listFiles().find(f => f.id === SAMPLE_PRICE_LIST)!
    const [id, ...more] = questionIds(await send(a, ASK))
    expect(more).toEqual([])
    const q = (await a.questions()).find(x => x.id === id)!
    expect(QuestionSchema.parse(q)).toEqual(q)
    expect(q).toMatchObject({
      state: 'open', chatId: 'order-tags', question: 'Delete this file from the Library?', options: ['Delete', 'Keep'],
      libraryDelete: { files: [{ id: SAMPLE_PRICE_LIST, name: file.name, type: file.type, size: file.size }] },
    })
    expect(inLibrary(a, SAMPLE_PRICE_LIST)).toBe(true)
  })

  it('Keep, or words of their own, deletes nothing (failure 2)', async () => {
    const a = fresh()
    const [id] = questionIds(await send(a, ASK))
    expect(await errorOf(a.answerQuestion(id!, { text: 'yes delete it' }))).toMatchObject({ code: 'invalid' })
    expect(await errorOf(a.answerQuestion(id!, 'Remove'))).toMatchObject({ code: 'invalid' })
    expect(inLibrary(a, SAMPLE_PRICE_LIST)).toBe(true)
    const before = new Set((await a.getChat('order-tags')).messages.map(m => m.id))
    vi.useFakeTimers()
    try {
      expect(await a.answerQuestion(id!, 'Keep')).toMatchObject({ state: 'answered', answer: 'Keep' })
      await vi.advanceTimersByTimeAsync(30_000)
    } finally { vi.useRealTimers() }
    expect(inLibrary(a, SAMPLE_PRICE_LIST)).toBe(true)
    const after = (await a.getChat('order-tags')).messages.filter(m => !before.has(m.id))
    expect(textsOf(after)).toEqual([`Nothing was deleted. ${a.listFiles().find(f => f.id === SAMPLE_PRICE_LIST)!.name} is still in the Library.`])
  })

  it('Delete removes exactly that file, and the agent says so; asked again, it finds nothing to delete (failures 3 and 4)', async () => {
    const a = fresh()
    const all = a.listFiles().map(f => f.id)
    const name = a.listFiles().find(f => f.id === SAMPLE_PRICE_LIST)!.name
    const [id] = questionIds(await send(a, ASK))
    const before = new Set((await a.getChat('order-tags')).messages.map(m => m.id))
    vi.useFakeTimers()
    try {
      expect(await a.answerQuestion(id!, 'Delete')).toMatchObject({ state: 'answered', answer: 'Delete' })
      await vi.advanceTimersByTimeAsync(30_000)
    } finally { vi.useRealTimers() }
    expect(a.listFiles().map(f => f.id)).toEqual(all.filter(x => x !== SAMPLE_PRICE_LIST))
    expect(a.getSnapshot().libraryDeleted).toEqual({ [SAMPLE_PRICE_LIST]: true })
    const after = (await a.getChat('order-tags')).messages.filter(m => !before.has(m.id))
    expect(textsOf(after)).toEqual([`Done. I deleted ${name} from the Library.`])
    // The Library's own restore brings it back, as after a delete on the page.
    const again = await send(a, ASK)
    expect(questionIds(again)).toEqual([])
    expect(textsOf(again)).toEqual(["I couldn't find that file in the Library, so there's nothing to delete."])
    await a.restoreFiles([SAMPLE_PRICE_LIST])
    expect(inLibrary(a, SAMPLE_PRICE_LIST)).toBe(true)
  })
})

describe('which asks take the delete script (failure 4)', () => {
  it.each(['Delete the price list from the Library.', 'please remove that old file from my library', 'Can you delete the price list in the Library?'])('takes %j', q => expect(isLibraryDeleteAsk(q)).toBe(true))
  it.each(['how do I delete things from the library?', 'use the price list I uploaded', 'delete order 1042', 'what is in the Library?'])('leaves %j to the other scripts', q => expect(isLibraryDeleteAsk(q)).toBe(false))

  const host = (scenario: string, deleted: Record<string, boolean> = {}) =>
    ({ demo: { scenario }, state: { libraryDeleted: deleted }, k: { traceKey: (t: string) => t } }) as unknown as Parameters<typeof libraryDeleteScript>[0]
  it('asks with a card only while the file is there and the demo shows questions; its steps read as searching, then asking to delete', () => {
    const s = libraryDeleteScript(host('Normal'), ASK)!
    expect(s.parts.at(-1)).toEqual({ type: 'question', questionId: pendingDelete([SAMPLE_PRICE_LIST]) })
    expect(pendingDeleteIds(pendingDelete(['a', 'b']))).toEqual(['a', 'b'])
    expect(pendingDeleteIds('')).toBeNull()
    expect(pendingDeleteIds('*')).toBeNull()
    expect(s.thinking.map(stepLabel)).toEqual(['Searching your Library', 'Asking to delete files from your Library'])
    for (const h of [host('Normal', { [SAMPLE_PRICE_LIST]: true }), host('First day'), host('Loading')]) {
      expect(libraryDeleteScript(h, ASK)?.parts).toEqual([{ type: 'text', text: "I couldn't find that file in the Library, so there's nothing to delete." }])
    }
    // A scenario with the file but no questions: an ordinary off-script ask.
    expect(libraryDeleteScript(host('Quiet day'), ASK)).toBeNull()
    expect(libraryDeleteScript(host('Normal'), 'use the price list I uploaded')).toBeNull()
  })
})
