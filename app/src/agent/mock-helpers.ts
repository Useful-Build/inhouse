// The demo's helpers (a script's `helpers`, mock-saved.ts), sent as the server sends them (core-ingest.ts): a beat every
// pause, after the script's steps. A helper starts with its `Agent` step and then `helper.started`, its id made from the
// turn's (the server's is the call's own); its steps carry that id; it ends with `helper.ended`. A Stop between beats
// ends the turn with the helpers still working, and the chat marks them stopped (view.ts).
import type { ChatEvent } from '../../shared/contract/runs'
import type { Script } from './mock-saved'

export async function playHelpers(turnId: string, plan: Script['helpers'], o: {
  pause: () => Promise<unknown>; over: () => boolean; step: (tool: string, helper?: string) => void; emit: (e: ChatEvent) => void
}): Promise<void> {
  const id = (i: number) => `${turnId}_h${i}`
  for (const beat of plan?.beats ?? []) {
    if (o.over()) return
    await o.pause()
    if (o.over()) return
    if ('start' in beat) {
      const h = plan!.list[beat.start]!
      o.step('Agent')
      o.emit({ type: 'helper.started', turnId, helperId: id(beat.start), name: h.name, work: h.work })
    } else if ('step' in beat) o.step(beat.tool, id(beat.step))
    else o.emit({ type: 'helper.ended', turnId, helperId: id(beat.end), outcome: beat.outcome })
  }
}
