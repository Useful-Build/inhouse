// The pictures of an answer while it is still being written, as an open tab draws them: the product's own events, in the
// order the engine sends them (each picture confirmed through the files port the product runs on), taken one by one by
// the browser's reducer. A reload reads the same pictures another way (db/chats.ts), so only this path shows a picture
// that lost its call on its way to the live `file` event. It would fail if:
//  - a finished picture showed beside its covered place instead of in it, so two pictures took more than two tiles;
//  - a picture made for a file showed at any moment before the answer's end, or once the file was saved.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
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
})
