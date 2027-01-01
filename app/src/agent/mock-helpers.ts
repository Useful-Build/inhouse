// The demo's helpers (a script's `helpers`, mock-saved.ts), sent as the server sends them (core-ingest.ts): a beat every
// pause, after the script's steps. A helper starts with its `Agent` step and then `helper.started`, its id made from the
// turn's (the server's is the call's own); its steps carry that id; it ends with `helper.ended`. A Stop between beats
// ends the turn with the helpers still working, and the chat marks them stopped (view.ts). The helpers it started come
// back as the server keeps them with the trace (runs-read.ts), on `now`'s clock, so a reopened task draws their rows.
import type { ChatEvent } from '../../shared/contract/runs'
import type { HelperRun, Script } from './mock-saved'

export async function playHelpers(turnId: string, plan: Script['helpers'], o: {
  pause: () => Promise<unknown>; over: () => boolean; step: (tool: string, helper?: string) => void; emit: (e: ChatEvent) => void
  /** ms since the turn was queued. */
  now: () => number
  /** Takes the helpers started, once the beats are over or the turn ended among them (none started: not called). */
  keep: (helpers: HelperRun[]) => void
}): Promise<void> {
  const id = (i: number) => `${turnId}_h${i}`
  const kept: HelperRun[] = []
  const play = async () => {
    for (const beat of plan?.beats ?? []) {
      if (o.over()) return
      await o.pause()
      if (o.over()) return
      if ('start' in beat) {
        const h = plan!.list[beat.start]!
        o.step('Agent')
        o.emit({ type: 'helper.started', turnId, helperId: id(beat.start), name: h.name, work: h.work })
        kept.push({ startMs: o.now(), helper: { id: id(beat.start), name: h.name, work: h.work } })
      } else if ('step' in beat) {
        o.step(beat.tool, id(beat.step))
        const k = kept.findIndex(x => x.helper.id === id(beat.step))
        if (k >= 0) kept[k] = { ...kept[k]!, steps: [...(kept[k]!.steps ?? []), { ms: o.now(), tool: beat.tool }] }
      }
      else {
        const ended = { ms: o.now(), outcome: beat.outcome, ...(beat.summary === undefined ? {} : { summary: beat.summary }) }
        o.emit({ type: 'helper.ended', turnId, helperId: id(beat.end), outcome: beat.outcome, ...(beat.summary === undefined ? {} : { summary: beat.summary }) })
        const k = kept.findIndex(x => x.helper.id === id(beat.end) && x.helper.ended === undefined)
        if (k >= 0) kept[k] = { ...kept[k]!, helper: { ...kept[k]!.helper, ended } }
      }
    }
  }
  await play()
  if (kept.length > 0) o.keep(kept)
}

export { imagesSaid, playImages } from './mock-images'
