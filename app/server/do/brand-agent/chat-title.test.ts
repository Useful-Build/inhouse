// A new chat's short title in the turn engine. Ways it could go wrong, written first:
//  - a later message, a resume, a job's step, structured output or a routine's run asks for a title (a chat named again
//    after the person has read it, or a routine's chat named from its prompt);
//  - a title the side model answered too slowly is never asked for again, or is asked for on every turn;
//  - a title replaces a name the person gave the chat, or lands on another person's chat;
//  - the model's words reach the chat as they came (quotes, a label, an answer instead of a name), or a blank answer
//    wipes the first message;
//  - a `title` event for a turn whose start never asked for one renames the chat (a runner can't name chats unasked);
//  - the open sidebar and top bar keep the first message until a reload (no `chat` notice to the owner).
import { describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { RunStart, TITLE_FROM_MAX_CHARS, type RunStart as Start } from '../../../shared/protocol/index.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { d1Chat, ev, fullAnswer, inAgent, MEMBER, OTHER, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'
import { titleFromOf } from './run-start.ts'

const startOf = (h: Harness, turnId: string): Start => h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as Start).find(s => s.runId === turnId)!
const turnId = (a: Awaited<ReturnType<Harness['core']['submitTurn']>>) => {
  if ('refused' in a) throw new Error(`refused: ${JSON.stringify(a)}`)
  return a.turnId
}
const chatRow = (id: string) => env.DB.prepare('SELECT title, custom_title FROM chats WHERE id = ?').bind(id).first<{ title: string; custom_title: string | null }>()

/** A chat's first turn, started and named `text` by the runner; the notices its owner's sockets were sent. */
async function named(h: Harness, chatId: string, text: string) {
  const id = turnId(await h.submit(chatId, `k-${chatId}`, { text: 'What sold best last week, by channel?' }))
  await settle()
  const notices = vi.spyOn(h.hub, 'changed')
  await h.push(id, ev.started(), { type: 'title', text })
  await settle()
  return { id, notices }
}

describe('which start asks for a title (titleFrom)', () => {
  it("only a chat's first turn: its message, trimmed; the next turn's start has none, and both parse", () => inAgent(async h => {
    await d1Chat('c_t1', MEMBER)
    const first = turnId(await h.submit('c_t1', 'k1', { text: '  What sold best last week, by channel?\n' }))
    await settle()
    expect(startOf(h, first).titleFrom).toBe('What sold best last week, by channel?')
    await h.push(first, ev.started(), { type: 'title', text: 'Best sellers by channel' }, ...fullAnswer('Linen shirts.', 2))
    await settle()
    const second = turnId(await h.submit('c_t1', 'k2', { text: 'And the week before?' }))
    await settle()
    expect('titleFrom' in startOf(h, second)).toBe(false)
    for (const id of [first, second]) expect(RunStart.safeParse(startOf(h, id)).success).toBe(true)
  }))

  it('a first turn whose title never came: the second turn asks again with the first message, once; a third never does', () => inAgent(async h => {
    await d1Chat('c_t8', MEMBER)
    const first = turnId(await h.submit('c_t8', 'k1', { text: 'What sold best last week, by channel?' }))
    await settle()
    // The side model answered too slowly: the runner cut the title and the turn ended without one.
    await h.push(first, ev.started(), ...fullAnswer('Linen shirts.', 2))
    await settle()
    const second = turnId(await h.submit('c_t8', 'k2', { text: 'And the week before?' }))
    await settle()
    expect(startOf(h, second).titleFrom).toBe('What sold best last week, by channel?')
    expect(RunStart.safeParse(startOf(h, second)).success).toBe(true)
    // Slow again: the third turn still doesn't ask.
    await h.push(second, ev.started(), ...fullAnswer('Wool coats.', 2))
    await settle()
    const third = turnId(await h.submit('c_t8', 'k3', { text: 'And online only?' }))
    await settle()
    expect('titleFrom' in startOf(h, third)).toBe(false)
  }))

  it('a title the D1 save failed on is asked for again on the second turn', () => inAgent(async h => {
    await d1Chat('c_t10', MEMBER)
    await env.DB.prepare("CREATE TRIGGER t10_no_title BEFORE UPDATE OF title ON chats WHEN OLD.id = 'c_t10' BEGIN SELECT RAISE(ABORT, 'title write refused'); END").run()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const first = turnId(await h.submit('c_t10', 'k1', { text: 'What sold best last week, by channel?' }))
      await settle()
      await h.push(first, ev.started(), { type: 'title', text: 'Best sellers by channel' }, ...fullAnswer('Linen shirts.', 2))
      await settle()
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'chat_title_save_failed' }))
      expect(await chatRow('c_t10')).toEqual({ title: 'A chat', custom_title: null })
      const second = turnId(await h.submit('c_t10', 'k2', { text: 'And the week before?' }))
      await settle()
      expect(startOf(h, second).titleFrom).toBe('What sold best last week, by channel?')
    } finally {
      await env.DB.prepare('DROP TRIGGER t10_no_title').run()
      error.mockRestore()
    }
  }))

  it("the second turn's asked title names the chat", () => inAgent(async h => {
    await d1Chat('c_t9', MEMBER)
    const first = turnId(await h.submit('c_t9', 'k1', { text: 'What sold best last week, by channel?' }))
    await settle()
    await h.push(first, ev.started(), ...fullAnswer('Linen shirts.', 2))
    await settle()
    const second = turnId(await h.submit('c_t9', 'k2', { text: 'And the week before?' }))
    await settle()
    await h.push(second, ev.started(), { type: 'title', text: 'Best sellers by channel' })
    await settle()
    expect(await chatRow('c_t9')).toEqual({ title: 'Best sellers by channel', custom_title: null })
  }))

  it('never a resume, a job step, structured output, a chat the server named (a fix), a routine (the system member) or a later turn; a long message is cut whole', () => {
    const base = { text: 'What sold best?', ownerId: MEMBER, resume: false, job: false, structured: false, otherTurns: 0 }
    expect(titleFromOf(base)).toBe('What sold best?')
    for (const over of [{ resume: true }, { job: true }, { structured: true }, { named: true }, { ownerId: SYSTEM_MEMBER_ID }, { otherTurns: 1 }, { text: ' \n ' }]) {
      expect(titleFromOf({ ...base, ...over }), JSON.stringify(over)).toBeUndefined()
    }
    // The second turn's ask again (`untitled`): only on the second turn, and never for a turn that couldn't ask at all.
    expect(titleFromOf({ ...base, otherTurns: 1, untitled: 'First question' })).toBe('First question')
    for (const over of [{ otherTurns: 2 }, { resume: true }, { job: true }, { structured: true }, { ownerId: SYSTEM_MEMBER_ID }]) {
      expect(titleFromOf({ ...base, otherTurns: 1, untitled: 'First question', ...over }), JSON.stringify(over)).toBeUndefined()
    }
    expect(titleFromOf({ ...base, text: 'x'.repeat(TITLE_FROM_MAX_CHARS + 5) })).toHaveLength(TITLE_FROM_MAX_CHARS)
    // A cut never leaves half of a character the start's JSON would carry as a lone surrogate.
    const cut = titleFromOf({ ...base, text: `${'x'.repeat(TITLE_FROM_MAX_CHARS - 1)}😀` })!
    expect(cut).toBe('x'.repeat(TITLE_FROM_MAX_CHARS - 1))
  })
})

describe("the runner's title event", () => {
  it("names the chat with the cleaned words and tells the owner's sockets, once", () => inAgent(async h => {
    await d1Chat('c_t2', MEMBER)
    const { notices } = await named(h, 'c_t2', '"Best sellers by channel."')
    expect(await chatRow('c_t2')).toEqual({ title: 'Best sellers by channel', custom_title: null })
    expect(notices.mock.calls).toEqual([[['chat'], MEMBER]])
  }))

  it('never replaces a name the person gave the chat, and tells no one', () => inAgent(async h => {
    await d1Chat('c_t3', MEMBER)
    await env.DB.prepare("UPDATE chats SET custom_title = 'Q3 channels' WHERE id = 'c_t3'").run()
    const { notices } = await named(h, 'c_t3', 'Best sellers by channel')
    expect(await chatRow('c_t3')).toEqual({ title: 'A chat', custom_title: 'Q3 channels' })
    expect(notices).not.toHaveBeenCalled()
  }))

  it.each([
    ['a blank answer', ' '],
    ['an answer instead of a name', 'Linen shirts sold best last week, mostly online and in the Leeds shop'],
    ['a refusal', "Sorry, I can't name that"],
  ])('%s leaves the first message as the title', (_, text) => inAgent(async h => {
    await d1Chat('c_t4', MEMBER)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { notices } = await named(h, 'c_t4', text)
    expect(await chatRow('c_t4')).toEqual({ title: 'A chat', custom_title: null })
    expect(notices).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'chat_title_unusable' }))
    warn.mockRestore()
  }))

  it("a title for a turn whose start didn't ask is refused loudly and renames nothing", () => inAgent(async h => {
    await d1Chat('c_t5', MEMBER)
    const first = turnId(await h.submit('c_t5', 'k1'))
    await settle()
    await h.push(first, ev.started(), ...fullAnswer('Done.', 2))
    await settle()
    // The second turn asks again for the title the first never got; the third doesn't ask.
    const second = turnId(await h.submit('c_t5', 'k2'))
    await settle()
    await h.push(second, ev.started(), ...fullAnswer('Done.', 2))
    await settle()
    const third = turnId(await h.submit('c_t5', 'k3'))
    await settle()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const notices = vi.spyOn(h.hub, 'changed')
    await h.push(third, ev.started(), { type: 'title', text: 'Renamed later' })
    await settle()
    expect((await chatRow('c_t5'))!.title).toBe('A chat')
    expect(notices.mock.calls.filter(c => c[0].includes('chat') && c[0].length === 1)).toEqual([])
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ event: 'chat_title_unasked' }))
    error.mockRestore()
  }))

  it('a title that comes after the turn finished, before its runner released it, still names the chat', () => inAgent(async h => {
    // A streaming turn ends first and its title follows (the runner no longer holds the end for it).
    await d1Chat('c_t7', MEMBER)
    const id = turnId(await h.submit('c_t7', 'k1', { text: 'What sold best last week, by channel?' }))
    await settle()
    const [started, text, checkpoint, success, released] = fullAnswer('Linen shirts.', 2)
    await h.push(id, started!, text!, checkpoint!, success!)
    await settle()
    expect(h.events(h.turn(id).run_id).map(e => e.type)).toContain('turn.finished')
    await h.push(id, { type: 'title', text: 'Best sellers by channel' }, released!)
    await settle()
    expect((await chatRow('c_t7'))!.title).toBe('Best sellers by channel')
    expect(h.turn(id).state).toBe('ended')
  }))

  it("never lands on another person's chat of the same id", () => inAgent(async h => {
    await d1Chat('c_t6', OTHER)
    const id = turnId(await h.submit('c_t6', 'k1'))
    await settle()
    await h.push(id, ev.started(), { type: 'title', text: 'Best sellers by channel' })
    await settle()
    expect((await chatRow('c_t6'))!.title).toBe('A chat')
  }))
})
