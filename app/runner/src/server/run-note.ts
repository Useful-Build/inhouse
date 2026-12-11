// What a run says of its own start for the timing record (`RunTiming`): why its chat's spare wasn't taken, which launch
// fields differed when its chat's spare or kept process was refused for another launch, and, on the container's first
// run, how the container came up. Held beside the run, not in it.
import type { BootMarks, RunBoot, SpareWhy } from '../../../shared/protocol/index.ts'
import type { RunConfig } from '../protocol/local.ts'
import type { KeptProcess, KeptTable, SpareProcess } from './kept.ts'

export type RunNote = { spareWhy?: SpareWhy; launchDiffers?: string; boot?: RunBoot }

export type RunNotes = {
  /** The run's note (made on first ask). */
  of(run: object): RunNote
  /**
   * `kept.take` for this run's start, writing into its note why a spare that was there wasn't taken (and the launch fields
   * that differed, for a spare or a kept process refused for another launch), or, for a chat's
   * first run (no resume, no `expect`, a message) that found none, why there was none; and on the container's first
   * run, how it came up.
   */
  take(
    kept: KeptTable,
    run: object,
    config: RunConfig,
    protocol: number,
    keep: boolean,
    accept: { kept: boolean; spare: boolean },
  ): KeptProcess | SpareProcess | null
}

export function createRunNotes(deps: {
  boot?: () => BootMarks
  sessionPrestart?: boolean
  /** Whether the chat's spare setup failed before its first message (consumes the fact). */
  setupFailed: (chatId: string) => boolean
}): RunNotes {
  const notes = new WeakMap<object, RunNote>()
  let bootReported = false
  const of = (run: object) => {
    let n = notes.get(run)
    if (n === undefined) notes.set(run, (n = {}))
    return n
  }
  return {
    of,
    take(kept, run, config, protocol, keep, accept) {
      const note = of(run)
      const taken = kept.take(config, protocol, keep, accept, (why, differs) => {
        if (why !== null) note.spareWhy = why
        if (differs !== undefined) note.launchDiffers = differs
      })
      if (taken === null && note.spareWhy === undefined && deps.sessionPrestart === true && !config.resume && config.expect === null && config.prompt !== '') {
        note.spareWhy = deps.setupFailed(config.chatId) ? 'setup_failed' : 'none'
      }
      if (!bootReported && deps.boot !== undefined) {
        bootReported = true
        note.boot = { ...deps.boot(), up_ms: Math.round(process.uptime() * 1000) }
      }
      return taken
    },
  }
}
