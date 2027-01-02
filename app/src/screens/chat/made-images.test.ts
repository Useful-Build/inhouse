// The places of an answer's made pictures. Ways it can fail, written first: a picture lands in another's place, or in the
// order it came instead of its own; a place waits for ever once the turn is over, or a failed one shows as waiting; a Stop
// leaves empty places; two calls mix; a turn with its trace gone loses its pictures; the ratio's words say another shape;
// Retry offers what can't help, or sends a refused prompt as it was; a picture made for a file takes a place in the chat, or
// one that ended up in no file is hidden for good; a picture fetched after all leaves its empty place with a Retry that
// would buy it again, or one that truly failed loses its own. Once the agent chose its results: they show out of its order, or a
// draft among them; a draft, a late picture or a failed one is nowhere; a deleted result lets a draft up; an old answer
// changes; the live answer and the stored one differ.
import { describe, expect, it, test } from 'vitest'
import { IMAGE_NOT_MADE } from '../../../shared/contract/images'
import type { ChatEvent, TurnFile } from '../../../shared/contract/runs'
import type { StepsSummary } from '../../../shared/contract/trace'
import { arranged, choiceOf, placesOf, quietCalls, readyWords, type AnswerCall } from './made-images'
import { NOT_MADE_TEXT, retryWords, shapeWords } from './made-words'
import { drawnOf, emptyView, reduce, type ChatView } from './view'

const file = (call: string, n: number, size = {}): TurnFile => ({ turnId: 't_1', fileId: `f_${call}${n}`, name: `${call}-${n}.png`, bytes: 1, contentType: 'image/png', image: { call, n, model: 'Muse Image 2.0', ...size } })
const call = (id: string, count: number, over: Partial<AnswerCall> = {}): AnswerCall => ({ call: id, count, width: 4, height: 5, notMade: [], live: true, ...over })
const said = (files: TurnFile[], calls: AnswerCall[]) => placesOf(files, calls).map(p => `${p.key} ${p.state === 'ready' ? p.file.fileId : p.state === 'failed' ? p.why : 'waiting'}`)

describe('placesOf', () => {
  it('fills each place by its number, whatever the order the pictures came in, and keeps the calls apart', () => {
    expect(said([file('b', 1), file('a', 3), file('a', 1)], [call('a', 4, { notMade: [{ n: 2, name: 'a-2', why: 'policy' }] }), call('b', 1)]))
      .toEqual(['a.1 f_a1', 'a.2 policy', 'a.3 f_a3', 'a.4 waiting', 'b.1 f_b1'])
  })
  it('waits only while the turn runs, and a Stop leaves no empty place', () => {
    expect(said([file('a', 1)], [call('a', 3, { live: false, notMade: [{ n: 2, name: 'a-2', why: 'stopped' }] })])).toEqual(['a.1 f_a1'])
  })
  it("one deleted from the Library has no place, live or stored, and comes back to its own; a try that failed before it doesn't come back in its stead", () => {
    const gone = { ...file('a', 2), deleted: true as const }
    for (const live of [true, false]) {
      expect(said([file('a', 1), gone, file('a', 3)], [call('a', 3, { live })])).toEqual(['a.1 f_a1', 'a.3 f_a3'])
      expect(said([file('a', 1), file('a', 2), file('a', 3)], [call('a', 3, { live })])).toEqual(['a.1 f_a1', 'a.2 f_a2', 'a.3 f_a3'])
    }
    // A turn whose trace is gone, and a place a later call filled.
    expect(said([file('old', 1), { ...file('old', 2), deleted: true }], [])).toEqual(['old.1 f_old1'])
    expect(placesOf([], [call('a', 1, { live: false, notMade: [{ n: 1, name: 'b-1', why: 'late' }] })], [{ ...file('b', 1), deleted: true }])).toEqual([])
  })
  it("shows a call only its files tell of, and leaves the answer's other files out", () => {
    const { image: _, ...chart } = file('x', 1)
    expect(said([chart, file('old', 2)], [])).toEqual(['old.2 f_old2'])
  })
  it("a picture's own size is its place's shape; until then it is the one asked for", () => {
    expect(placesOf([file('a', 1, { width: 1200, height: 800 }), file('a', 2)], [call('a', 3)]).map(p => [p.width, p.height])).toEqual([[1200, 800], [4, 5], [4, 5]])
  })
})

describe('pictures made for a file of the same answer', () => {
  const RUN = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const AT = { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }
  const [A, B] = ['t_Aaaaaaaaaaaaaaaaaaaaaa', 't_Bbbbbbbbbbbbbbbbbbbbbb']
  const view = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, RUN), emptyView())
  const begun = (t: string): ChatEvent[] => [{ type: 'turn.queued', turnId: t, messageId: `${t}.u`, text: 'A page with two prints', attachments: [], priority: 'next', by: 'm_sam' }, { type: 'turn.started', turnId: t, model: 'sonnet' }]
  const open: ChatEvent = { type: 'run.started', runId: RUN, chatId: 'c_1' }
  const closed: ChatEvent = { type: 'run.finished', runId: RUN, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }
  const places = (t: string, id: string, count: number, forFile: boolean): ChatEvent => ({ type: 'images', turnId: t, call: id, count, width: 4, height: 5, notMade: [], ...(forFile ? { forFile: true as const } : {}) })
  const saved = (t: string, f: TurnFile): ChatEvent => ({ type: 'file', ...f, turnId: t })
  const { image: _, ...page } = file('page', 1)
  const done = (t: string): ChatEvent => ({ type: 'turn.finished', turnId: t, outcome: 'done' })
  const drawn = (v: ChatView, ...turns: string[]) => {
    const d = drawnOf(v, undefined, new Map(), new Set(turns))
    return { files: d.files.map(f => f.fileId), places: said(d.files, d.calls) }
  }

  it("hold no place and draw no picture while the answer runs, and the answer's own pictures keep theirs", () => {
    const v = view(open, ...begun(A), places(A, 'm', 2, true), saved(A, file('m', 1)), places(A, 'a', 2, false), saved(A, file('a', 1)))
    expect(drawn(v, A)).toEqual({ files: ['f_a1'], places: ['a.1 f_a1', 'a.2 waiting'] })
  })
  it("stay out when that file is deleted from the Library, and aren't counted: only the file is gone from the answer", () => {
    const stored = [file('m', 1), { ...file('m', 2), deleted: true as const }, { ...page, deleted: true as const }].map(f => ({ ...f, turnId: A }))
    const summary = { images: [{ call: 'm', count: 2, width: 4, height: 5, notMade: [], forFile: true as const }] } as unknown as StepsSummary
    const d = drawnOf(undefined, stored, new Map([[A, summary]]), new Set([A]))
    expect([d.files.map(f => f.fileId), placesOf(d.files, d.calls)]).toEqual([[page.fileId], []])
  })
  it('stay out once the file is saved, whether it comes before the turn ends or after: the file is the result', () => {
    const made = [open, ...begun(A), places(A, 'm', 2, true), saved(A, file('m', 1)), saved(A, file('m', 2))]
    const none = { files: [], places: [] }
    const filed = { files: [page.fileId], places: [] }
    expect(drawn(view(...made, saved(A, page), done(A)), A)).toEqual(filed)
    // The file's confirm can follow the turn's end: until the run is over, one may still come.
    expect(drawn(view(...made, done(A)), A)).toEqual(none)
    expect(drawn(view(...made, done(A), saved(A, page)), A)).toEqual(filed)
    expect(drawn(view(...made, done(A), saved(A, page), closed), A)).toEqual(filed)
  })
  it("a picture whose word was lost is waited for until its call is answered, not until the answer ends", () => {
    const step = (n: number, type: 'step' | 'step.ended'): ChatEvent => (type === 'step' ? { type, turnId: A, stepId: `${A}.s${n}`, label: 'Working on your images', tool: 'mcp__inhouse__make_image' } : { type, turnId: A, stepId: `${A}.s${n}` })
    const one = [open, ...begun(A), step(0, 'step'), places(A, 'a', 2, false), saved(A, file('a', 1))]
    expect(drawn(view(...one), A).places).toEqual(['a.1 f_a1', 'a.2 waiting'])
    expect(drawn(view(...one, step(0, 'step.ended')), A).places).toEqual(['a.1 f_a1'])
    // A second call keeps its places while it runs, also when they come before its step.
    expect(drawn(view(...one, step(0, 'step.ended'), places(A, 'b', 1, false)), A).places).toContain('b.1 waiting')
    expect(drawn(view(...one, step(0, 'step.ended'), places(A, 'b', 1, false), step(1, 'step')), A).places).toContain('b.1 waiting')
    // A picture that comes after all is drawn.
    expect(drawn(view(...one, step(0, 'step.ended'), saved(A, file('a', 2))), A).places).toEqual(['a.1 f_a1', 'a.2 f_a2'])
  })
  it('are drawn after all when the run ends with no file to hold them, and in a chat read from its history', () => {
    const all = { files: ['f_m1', 'f_m2'], places: ['m.1 f_m1', 'm.2 f_m2'] }
    expect(drawn(view(open, ...begun(A), places(A, 'm', 2, true), saved(A, file('m', 1)), saved(A, file('m', 2)), done(A), closed), A)).toEqual(all)
    const stored = [file('m', 1), file('m', 2)].map(f => ({ ...f, turnId: A }))
    const steps = new Map([[A, { images: [call('m', 2, { forFile: true })] } as unknown as StepsSummary]])
    const read = (files: TurnFile[]) => { const d = drawnOf(undefined, files, steps, new Set([A])); return said(d.files, d.calls) }
    expect(read(stored)).toEqual(all.places)
    expect(read([...stored, { ...page, turnId: A }])).toEqual([])
  })
  it('are not held back by a run that goes on to its next turn: that turn starting ends the wait for a file', () => {
    const made = [open, ...begun(A), places(A, 'm', 1, true), saved(A, file('m', 1)), done(A)]
    const next: ChatEvent = { type: 'turn.queued', turnId: B, messageId: `${B}.u`, text: 'And one more', attachments: [], priority: 'next', by: 'm_sam' }
    expect(drawn(view(...made, next), A).places).toEqual([])
    expect(drawn(view(...made, ...begun(B)), A).places).toEqual(['m.1 f_m1'])
  })
  it("one turn's file never hides the pictures of another turn of its block, nor do its own show for the other's lack of one", () => {
    const v = view(open, ...begun(A), saved(A, page), done(A), ...begun(B), places(B, 'm', 1, true), saved(B, file('m', 1)), done(B), closed)
    expect(drawn(v, A, B)).toEqual({ files: [page.fileId, 'f_m1'], places: ['m.1 f_m1'] })
    const w = view(open, ...begun(A), places(A, 'm', 1, true), saved(A, file('m', 1)), saved(A, page), done(A), ...begun(B), places(B, 'a', 1, false), saved(B, file('a', 1)), done(B), closed)
    expect(drawn(w, A, B)).toEqual({ files: [page.fileId, 'f_a1'], places: ['a.1 f_a1'] })
  })
  it("say that image making isn't set up all the same, and leave out every other failure, which the agent says in its words", () => {
    const failed: ChatEvent = { type: 'images', turnId: A, call: 'm', count: 2, width: 4, height: 5, forFile: true, notMade: [{ n: 1, name: 'm-1', why: 'setup' }, { n: 2, name: 'm-2', why: 'late' }] }
    expect(drawn(view(open, ...begun(A), failed), A).places).toEqual(['m.1 setup'])
    expect(drawn(view(open, ...begun(A), failed, saved(A, page), done(A), closed), A)).toEqual({ files: [page.fileId], places: ['m.1 setup'] })
    const refused: ChatEvent = { ...failed, notMade: [{ n: 1, name: 'm-1', why: 'key' }] }
    expect(drawn(view(open, ...begun(A), refused), A).places).toEqual(['m.1 key'])
  })
  it('a call that says nothing is drawn as before, with a file beside it or not', () => {
    expect(quietCalls([file('a', 1), page], [call('a', 2)], true)).toEqual([])
    expect(quietCalls([file('a', 1), page], [call('a', 2), call('m', 1, { forFile: true })], false)).toEqual(['m'])
  })
})

describe('a picture that was not saved at first and is fetched later, under the name its place had', () => {
  const RUN = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const [A, B] = ['t_Aaaaaaaaaaaaaaaaaaaaaa', 't_Bbbbbbbbbbbbbbbbbbbbbb']
  const missed = call('a', 3, { live: false, notMade: [{ n: 1, name: 'mug-7c1e40-1', why: 'unsaved' }, { n: 2, name: 'mug-7c1e40-10', why: 'unsaved' }] })
  const fetched: TurnFile = { ...file('b', 1), name: 'mug-7c1e40-1.webp' }
  const places = (stored: TurnFile[], view: ChatView | undefined, turn: string) => {
    const steps = new Map([[A, { images: [missed] } as unknown as StepsSummary], [B, { images: [call('b', 1)] } as unknown as StepsSummary]])
    const d = drawnOf(view, stored, steps, new Set([turn]))
    return placesOf(d.files, d.calls, d.saved).map(p => `${p.key} ${p.state}`)
  }

  it('leaves no failed place in the same answer or an earlier one, read back or live, and one still missing keeps its own', () => {
    expect(said([file('a', 3), fetched], [missed, call('b', 1)])).toEqual(['a.2 unsaved', 'a.3 f_a3', 'b.1 f_b1'])
    const first = { ...file('a', 3), turnId: A }
    expect(places([first], undefined, A)).toEqual(['a.1 failed', 'a.2 failed', 'a.3 ready'])
    expect(places([first, { ...fetched, turnId: B }], undefined, A)).toEqual(['a.2 failed', 'a.3 ready'])
    expect(places([first, { ...fetched, turnId: B }], undefined, B)).toEqual(['b.1 ready'])
    const live = reduce(emptyView(), { type: 'file', ...fetched, turnId: B }, { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }, RUN)
    expect(places([first], live, A)).toEqual(['a.2 failed', 'a.3 ready'])
  })
  it('a file of that name no image model made hides nothing', () => {
    const { image: _, ...upload } = fetched
    expect(said([upload], [missed])).toEqual(['a.1 unsaved', 'a.2 unsaved'])
  })
})

describe('the results the agent chose, and its drafts', () => {
  const RUN = 'r_Rrrrrrrrrrrrrrrrrrrrrr'
  const AT = { iso: '2026-12-10T10:00:00.000Z', ms: Date.UTC(2026, 11, 10, 10) }
  const [A, B] = ['t_Aaaaaaaaaaaaaaaaaaaaaa', 't_Bbbbbbbbbbbbbbbbbbbbbb']
  const view = (...events: ChatEvent[]): ChatView => events.reduce((v, e) => reduce(v, e, AT, RUN), emptyView())
  const begun = (t: string): ChatEvent[] => [{ type: 'turn.queued', turnId: t, messageId: `${t}.u`, text: 'Eight product pictures', attachments: [], priority: 'next', by: 'm_sam' }, { type: 'turn.started', turnId: t, model: 'sonnet' }]
  const start: ChatEvent[] = [{ type: 'run.started', runId: RUN, chatId: 'c_1' }, ...begun(A)]
  const images = (id: string, count: number, over: Partial<AnswerCall> = {}): ChatEvent => { const { live: _, ...c } = call(id, count, over); return { type: 'images', turnId: A, ...c } }
  const saved = (f: TurnFile): ChatEvent => ({ type: 'file', ...f, turnId: A })
  const plain = (name: string, contentType = 'image/png'): TurnFile => ({ turnId: A, fileId: `f_${name}`, name, bytes: 1, contentType })
  const chosen = (results: TurnFile[], drafts: TurnFile[], turnId = A): ChatEvent => ({ type: 'images.chosen', turnId, results: results.map((f, i) => ({ ...f, turnId, pick: i + 1 })), drafts: drafts.map(f => f.fileId) })
  const done: ChatEvent[] = [{ type: 'turn.finished', turnId: A, outcome: 'done' }, { type: 'run.finished', runId: RUN, turns: 1, durationMs: 1, cost: { minor: 0, currency: 'USD' } }]

  const groups = (v: ChatView | undefined, stored: TurnFile[] | undefined, steps: ReadonlyMap<string, StepsSummary>, turns: string[]) => {
    const d = drawnOf(v, stored, steps, new Set(turns))
    const { results, drafts } = arranged(d.files, placesOf(d.files, d.calls, d.saved))
    const say = (l: typeof results) => l.map(x => ('file' in x ? x.file.fileId.slice(2) : `${x.key} ${x.state}`)).join(' ')
    return [say(results), say(drafts)]
  }
  /** The live view's groups; the same files and calls read from the history give the same once nothing is still to come. */
  const shown = (v: ChatView, ...turns: string[]) => {
    const live = groups(v, undefined, new Map(), turns.length > 0 ? turns : [A])
    if (v.live === null) {
      const steps = new Map(Object.entries(v.images).map(([id, c]) => [id, { images: c } as unknown as StepsSummary]))
      expect(groups(undefined, v.files, steps, turns.length > 0 ? turns : [A]), 'read from the history').toEqual(live)
    }
    return live
  }
  const four = [...start, images('a', 4), saved(file('a', 1)), saved(file('a', 2)), saved(file('a', 3)), saved(file('a', 4))]
  const pick = chosen([file('a', 3), plain('final'), file('a', 1)], [file('a', 2), file('a', 4)])

  it('before a choice everything shows as it was made, and so does an answer with none or one stopped before it', () => {
    expect(shown(view(...four))).toEqual(['a1 a2 a3 a4', ''])
    expect(shown(view(...four, saved(plain('chart')), ...done))).toEqual(['a1 a2 a3 a4 chart', ''])
    expect(shown(view(...start, images('a', 3), saved(file('a', 2)), { type: 'turn.finished', turnId: A, outcome: 'stopped' }))).toEqual(['a2', ''])
  })
  it("after it the results show in the agent's order, one the chat hadn't heard of among them, and the rest are drafts", () => {
    expect(shown(view(...four, pick))).toEqual(['a3 final a1', 'a2 a4'])
    expect(shown(view(...four, pick, ...done))).toEqual(['a3 final a1', 'a2 a4'])
  })
  it('a second choice replaces the first', () => {
    const again = chosen([file('a', 2), file('a', 3)], [file('a', 1), file('a', 4), plain('final')])
    expect(shown(view(...four, pick, again, ...done))).toEqual(['a2 a3', 'a1 a4 final'])
  })
  it('a picture made or saved after the choice joins after the results', () => {
    expect(shown(view(...four, pick, images('b', 2), saved(file('b', 1))))).toEqual(['a3 final a1 b1 b.2 waiting', 'a2 a4'])
    expect(shown(view(...four, pick, ...done, saved(plain('left-out'))))).toEqual(['a3 final a1 left-out', 'a2 a4'])
  })
  it('a place that failed goes with the drafts, and after the results when there are none; the line that image making is off stays out', () => {
    const failed = images('b', 2, { notMade: [{ n: 1, name: 'b-1', why: 'late' }, { n: 2, name: 'b-2', why: 'setup' }] })
    expect(shown(view(...four, failed, pick, ...done))).toEqual(['a3 final a1 b.2 failed', 'a2 a4 b.1 failed'])
    expect(shown(view(...start, images('a', 2), saved(file('a', 1)), saved(file('a', 2)), failed, chosen([file('a', 2), file('a', 1)], []), ...done))).toEqual(['a2 a1 b.1 failed b.2 failed', ''])
  })
  it('a deleted result leaves its place to nobody, and a deleted draft is out of the drafts', () => {
    const v = view(...four, pick, ...done)
    const gone = (...ids: string[]) => ({ ...v, files: v.files.map(f => (ids.includes(f.fileId) ? { ...f, deleted: true as const } : f)) })
    expect(shown(gone('f_a3', 'f_a2'))).toEqual(['final a1', 'a4'])
    expect(shown(gone('f_a3', 'f_final', 'f_a1'))).toEqual(['', 'a2 a4'])
    expect(choiceOf(gone('f_a3').files)).toBe(choiceOf(v.files))
  })
  it('a turn that saved only drafts shows them as results', () => {
    const made = [...start, images('m', 2, { forFile: true }), saved({ ...file('m', 1), pick: 0 }), saved({ ...file('m', 2), pick: 0 })]
    expect(shown(view(...made))).toEqual(['', ''])
    expect(shown(view(...made, ...done))).toEqual(['m1 m2', ''])
  })
  it('pictures made for a file are its drafts once it is there, and nothing before that, unless the agent chose one', () => {
    const made = [...start, images('m', 2, { forFile: true }), saved({ ...file('m', 1), pick: 0 }), saved({ ...file('m', 2), pick: 0 })]
    const page = plain('page', 'text/html')
    expect(shown(view(...made, saved(page)))).toEqual(['page', 'm1 m2'])
    expect(shown(view(...made, saved(page), ...done))).toEqual(['page', 'm1 m2'])
    expect(shown(view(...made, chosen([file('m', 2)], [file('m', 1)])))).toEqual(['m2', ''])
  })
  it("each turn's choice orders its own pictures, in a block of two turns", () => {
    const next = [...begun(B), { type: 'file' as const, ...file('b', 1), turnId: B }, { type: 'file' as const, ...file('b', 2), turnId: B }]
    const v = view(...four, pick, done[0]!, ...next, chosen([file('b', 2), file('b', 1)], [], B), { type: 'turn.finished', turnId: B, outcome: 'done' }, done[1]!)
    expect(shown(v, A, B)).toEqual(['a3 final a1 b2 b1', 'a2 a4'])
  })
  it('a tab that read the history before the choice follows the live word, and one that read it after shows it before the live word comes', () => {
    const before = view(...four).files
    const after = view(...four, pick).files
    expect(groups(view(...four, pick), before, new Map(), [A])).toEqual(['a3 final a1', 'a2 a4'])
    expect(groups(view(...four), after, new Map(), [A])).toEqual(['a3 final a1', 'a2 a4'])
  })
  it('a result deleted before the choice is told stays deleted', () => {
    const v = view(...four)
    const marked = { ...v, files: v.files.map(f => (f.fileId === 'f_a3' ? { ...f, deleted: true as const } : f)) }
    expect(shown(reduce(marked, pick, AT, RUN))).toEqual(['final a1', 'a2 a4'])
  })
})

test('readyWords counts only while some are there and others still come', () => {
  const words = (files: TurnFile[], c: AnswerCall) => readyWords(placesOf(files, [c]))
  expect(words([], call('a', 4))).toBeNull()
  expect(words([file('a', 2), file('a', 4)], call('a', 4))).toBe('2 of 4 ready')
  expect(words([file('a', 2)], call('a', 2, { notMade: [{ n: 1, name: 'a-1', why: 'late' }] }))).toBeNull()
  // The calls that are over aren't counted with the one still running.
  const calls = [call('a', 4), call('b', 3)]
  const first = [1, 2, 3, 4].map(n => file('a', n))
  expect(readyWords(placesOf(first, calls))).toBeNull()
  expect(readyWords(placesOf([...first, file('b', 2)], calls))).toBe('1 of 3 ready')
})

test('every reason has its words, and Retry changes what the model refused', () => {
  for (const why of IMAGE_NOT_MADE) if (why !== 'stopped') expect(NOT_MADE_TEXT[why]).toMatch(/^[A-Z](?:[^.]|\. [A-Z])+$/)
  // The one reason that cost money says so.
  expect(NOT_MADE_TEXT.unsaved).toBe("Made and paid for, but couldn't be saved")
  expect(retryWords('mug-7c1e40-3', 'late')).toBe('Try the image "mug-7c1e40-3" again.')
  expect(retryWords('mug-7c1e40-3', 'policy')).toBe('Try the image "mug-7c1e40-3" again with a different description.')
  expect(retryWords('mug-7c1e40-3', 'setup')).toBeNull()
  expect(retryWords('mug-7c1e40-3', 'key')).toBeNull()
})

test.each([[1024, 1024, '1:1'], [896, 1120, '4:5'], [1344, 768, '16:9'], [768, 1344, '9:16'], [1536, 672, '21:9'], [1000, 370, '1000 x 370']])('%i by %i is %s', (w, h, words) => {
  expect(shapeWords(w, h)).toBe(words)
})
