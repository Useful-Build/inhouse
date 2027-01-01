// The pictures of an answer while it is still being written, as an open tab draws them: the product's own events, in the
// order the engine sends them (each picture confirmed through the files port the product runs on), taken one by one by
// the browser's reducer. A reload reads the same pictures another way (db/chats.ts), so only this path shows a picture
// that lost its call on its way to the live `file` event. It would fail if:
//  - a finished picture showed beside its covered place instead of in it, so two pictures took more than two tiles;
//  - a picture made for a file showed at any moment before the answer's end, or once the file was saved;
//  - the agent's choice came in pieces: a result shown before the others were saved, or one of its own files by itself.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { fileStore } from '../../files-io/store.ts'
import { chooseImages } from '../../images/choose.ts'
import { ASKER, world } from '../../outbox/test-support.ts'
import { inAgent } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { Tab } from '../../testing/brand-agent/chat-readers.ts'
import { Play, SEND, playOptions } from '../../testing/brand-agent/chat-script.ts'
import type { Move } from '../../testing/brand-agent/chat-script.ts'
import { placesOf } from '../../../src/screens/chat/made-images'
import { drawnOf, emptyView, reduce } from '../../../src/screens/chat/view'

const AT = { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }

/** What the chat draws of the answer's pictures and files after each event that changes it: a place's state, or a loose file's type. */
function tilesByMoment(h: Harness): string[][] {
  const t = h.turns()[0]!
  let v = emptyView()
  const moments: string[][] = []
  for (const e of h.events(t.run_id)) {
    v = reduce(v, e, AT, t.run_id)
    const drawn = drawnOf(v, undefined, new Map(), new Set([t.turn_id]))
    const tiles = [...placesOf(drawn.files, drawn.calls).map(p => p.state), ...drawn.files.filter(f => f.image === undefined).map(f => f.contentType)]
    if (tiles.join() !== (moments.at(-1) ?? []).join()) moments.push(tiles)
  }
  return moments
}

async function played(moves: readonly Move[]): Promise<string[][]> {
  let moments: string[][] = []
  await inAgent(async h => {
    const play = await new Play(h).open()
    const tab = new Tab({ h, id: play.chat, owner: ASKER }, 'the open tab')
    for (const m of moves) { await play.play(m); await tab.read() }
    expect(tab.unread, 'events the browser cannot read').toEqual([])
    moments = tilesByMoment(h)
  }, playOptions)
  return moments
}

beforeAll(() => world(env.DB))

describe('pictures in an answer that is still being written', () => {
  it('each opens the place kept for it, and no tile is added beside them', async () => {
    expect(await played([SEND, { do: 'images', missed: false, forFile: false }, { do: 'say', parts: 1 }, { do: 'end', how: 'done' }]))
      .toEqual([['waiting', 'waiting'], ['waiting', 'ready'], ['ready', 'ready']])
  })
  it('those made for a file are never drawn: the file is all the answer shows', async () => {
    expect(await played([SEND, { do: 'images', missed: false, forFile: true }, { do: 'say', parts: 1 }, { do: 'file', deck: false, pages: 1 }, { do: 'end', how: 'done' }]))
      .toEqual([['text/plain']])
  })
  it('the choice of the results is one change, and no file it names is told of by itself', async () => {
    await inAgent(async h => {
      const play = await new Play(h).open()
      for (const m of [SEND, { do: 'images', missed: false, forFile: false }, { do: 'choose', changed: false }, { do: 'images', missed: true, forFile: false }, { do: 'say', parts: 1 }, { do: 'end', how: 'done' }] satisfies Move[]) await play.play(m)
      const events = h.events(h.turns()[0]!.run_id)
      const at = events.findIndex(e => e.type === 'images.chosen')
      const chosen = events[at] as Extract<(typeof events)[number], { type: 'images.chosen' }>
      expect(events.filter(e => e.type === 'images.chosen')).toHaveLength(1)
      expect(chosen.results.map(f => [f.pick, f.contentType, f.pixels])).toEqual([[1, 'image/png', { width: 40, height: 50 }], [2, 'image/jpeg', undefined]])
      // Every file it names is saved by then: a reload at that moment reads the same.
      const saved = (await env.DB.prepare("SELECT id, pick FROM chat_files WHERE chat_id = ? AND state = 'saved' AND pick IS NOT NULL ORDER BY pick").bind(play.chat).all<{ id: string; pick: number }>()).results
      expect(saved).toEqual([...chosen.drafts.map(id => ({ id, pick: 0 })), ...chosen.results.map(f => ({ id: f.fileId, pick: f.pick }))])
      const told = events.filter(e => e.type === 'file')
      expect(told.map(e => e.fileId)).not.toContain(chosen.results[0]!.fileId)
      // The one that came after the choice has no place in it.
      expect(told.map(e => e.pick)).toEqual([undefined, undefined, undefined])
      expect(events.findLastIndex(e => e.type === 'file')).toBeGreaterThan(at)
    }, playOptions)
  })
  it('a picture deleted while the answer runs stays deleted in the open tab when the choice comes', async () => {
    await inAgent(async h => {
      const play = await new Play(h).open()
      for (const m of [SEND, { do: 'images', missed: false, forFile: false }, { do: 'choose', changed: false }, { do: 'end', how: 'done' }] satisfies Move[]) await play.play(m)
      const run = h.turns()[0]!.run_id
      let v = emptyView()
      for (const e of h.events(run)) {
        // The Library's notice marks the tab's files (src/state/file-marks.ts) just before the choice.
        if (e.type === 'images.chosen') v = { ...v, files: v.files.map(f => ({ ...f, deleted: true as const })) }
        v = reduce(v, e, AT, run)
      }
      const byPick = (pick: number) => v.files.find(f => f.pick === pick)
      expect([0, 1, 2].map(pick => byPick(pick)?.deleted)).toEqual([true, undefined, true])
    }, playOptions)
  })
  it.each<['stop' | 'interrupt']>([['stop'], ['interrupt']])('a %s while the sizes are read leaves no choice: nothing is saved, marked or told', async how => {
    await inAgent(async h => {
      const play = await new Play(h).open()
      for (const m of [SEND, { do: 'images', missed: false, forFile: false }] satisfies Move[]) await play.play(m)
      const t = h.turns()[0]!
      const final = `f_${'S'.repeat(21)}${how === 'stop' ? '1' : '2'}`
      await env.DB.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms)
        VALUES (?, ?, 'output', 'outputs/final.png', 'final.png', 'image/png', 10, 'x', 'chats/final', 'pending', ?, ?)`).bind(final, play.chat, t.turn_id, h.clock.now).run()
      const rows = async () => (await env.DB.prepare('SELECT id, state, pick FROM chat_files WHERE chat_id = ? ORDER BY id').bind(play.chat).all()).results
      const before = await rows()
      const by = { kind: 'person', memberId: ASKER } as const
      const answer = await chooseImages({ chatId: play.chat, turnId: t.turn_id }, ['outputs/final.png'], {
        files: { ...fileStore({ db: env.DB, bucket: {} as never }), readBytes: async () => { h.core[how](t.turn_id, by); return null } },
        rpc: h.core, log: () => undefined,
      })
      expect(await rows()).toEqual(before)
      expect(answer).toEqual({ refused: 'stopped' })
      expect(h.events(t.run_id).filter(e => e.type === 'images.chosen')).toEqual([])
    }, playOptions)
  })
  it('a file told of by itself keeps every field a reload would give it', () => {
    const file = { turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'a.png', bytes: 10, contentType: 'image/png', pixels: { width: 40, height: 50 }, pick: 1 }
    expect(reduce(emptyView(), { type: 'file', ...file }, AT, 'r_1').files).toEqual([file])
  })
  it('a chosen file the agent then changes takes its own place: the whole choice is told again, and the old one is a draft', async () => {
    await inAgent(async h => {
      const play = await new Play(h).open()
      for (const m of [SEND, { do: 'images', missed: false, forFile: false }, { do: 'choose', changed: true }, { do: 'end', how: 'done' }] satisfies Move[]) await play.play(m)
      const events = h.events(h.turns()[0]!.run_id)
      const [first, second, ...more] = events.filter(e => e.type === 'images.chosen')
      expect(more).toEqual([])
      expect(second!.results.map(f => f.pick)).toEqual([1, 2])
      expect(second!.results[0]!.name).toBe(first!.results[0]!.name)
      expect(second!.results[0]!.fileId).not.toBe(first!.results[0]!.fileId)
      expect(second!.results[1]).toEqual(first!.results[1])
      expect([...second!.drafts].sort()).toEqual([...first!.drafts, first!.results[0]!.fileId].sort())
      expect(events.filter(e => e.type === 'file')).toHaveLength(2)
    }, playOptions)
  })
})
