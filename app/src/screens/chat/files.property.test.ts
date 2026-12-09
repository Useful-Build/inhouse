// An answer's file chips after a reload. Ways it can fail, written first: a reload's history gives an answer other files
// than its live `file` events did, or in another order; a turn read on two history pages shows a file twice; a run
// followed after the reload replays a stored turn's files and doubles its chips; a turn's chips go under another turn.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { ChatEvent, TurnFile } from '../../../shared/contract/runs'
import { eachFileOnce } from './notes'
import { emptyView, filesOfTurns, reduce } from './view'
import type { ChatView } from './view'

const AT = { iso: '2026-11-20T00:00:00.000Z', ms: 1 }
const id22 = (prefix: string, n: number) => `${prefix}_${n.toString(36).padStart(22, '0')}`
const TYPES = ['text/html', 'text/csv', 'image/png', 'image/svg+xml', 'application/pdf'] as const

/** Turns in order, each with the files it saved (ids unique across the chat, as the server's are). */
const chat = fc.array(fc.array(fc.record({ name: fc.constantFrom('board.html', 'week.csv', 'chart.png', 'a.pdf'), bytes: fc.nat({ max: 5000 }), contentType: fc.constantFrom(...TYPES) }), { maxLength: 4 }), { minLength: 1, maxLength: 6 })
  .map(turns => {
    let n = 0
    return turns.map((files, t) => ({ turnId: id22('t', t), files: files.map((f): TurnFile => ({ turnId: id22('t', t), fileId: id22('f', n++), ...f })) }))
  })

const fileEvent = (f: TurnFile): ChatEvent => ({ type: 'file', ...f })
const view = (events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, 'r_Rrrrrrrrrrrrrrrrrrrrrr'), emptyView())

/** The store's read of history pages, newest first, each older page's files before what is shown (store.ts `loadHistory`). */
const readPages = (pages: TurnFile[][]): TurnFile[] => pages.reduce<TurnFile[]>((shown, older) => eachFileOnce([...older, ...shown]), [])

describe('an answer has the same files live and after a reload', () => {
  test.prop([chat, fc.array(fc.nat(), { maxLength: 5 }), fc.array(fc.nat(), { maxLength: 4 }), fc.nat()])(
    'live events, history pages (a turn on two) and a followed run\'s replay give every turn the same chips, each once',
    (turns, cuts, repeats, replayFrom) => {
      const all = turns.flatMap(t => t.files)
      // Live: each file event as it came, some sent again (a reconnect's replay).
      const live = view([...all, ...repeats.flatMap(i => (all.length ? [all[i % all.length]!] : []))].map(fileEvent))
      // History: the turns cut into pages at random places, a page's first turn also the next page's last (it straddles).
      const bounds = [...new Set(cuts.map(c => c % turns.length))].sort((a, b) => a - b)
      const pages = [0, ...bounds].map((start, i, s) => turns.slice(Math.max(0, start - 1), (s[i + 1] ?? turns.length - 1) + 1))
      const stored = readPages(pages.reverse().map(p => p.flatMap(t => t.files)))
      // After the reload, a run followed from its first event replays some stored turns' files.
      const replay = view(all.slice(replayFrom % (all.length + 1)).map(fileEvent))
      const groups = [...turns.map(t => new Set([t.turnId])), new Set(turns.map(t => t.turnId))]
      for (const ids of groups) {
        const shown = filesOfTurns(live, undefined, ids)
        expect(filesOfTurns(undefined, stored, ids), 'history alone').toEqual(shown)
        expect(filesOfTurns(replay, stored, ids), 'history and a replay').toEqual(shown)
        expect(shown.every(f => ids.has(f.turnId)), 'only these turns\' files').toBe(true)
      }
    },
  )
})
