// What a run says of its own start for the timing record (`RunTiming`): why no waiting process served it, which launch
// fields differed when its chat's spare or kept process was refused for another launch, and, on the container's first
// run, how the container came up. Held beside the run, not in it.
import type { IncomingMessage } from 'node:http'
import type { BootMarks, KeptFreshWhy, RunBoot, SpareWhy } from '../../../shared/protocol/index.ts'
import { COLD_WHY_HEADER } from '../../../shared/protocol/spare.ts'
import type { RunConfig } from '../protocol/local.ts'
import type { KeptProcess, KeptTable, SpareProcess } from './kept.ts'

/** `coldWhy` and `toolsRemoved`: `RunTiming`'s `cold_why` (sent only when `coldAsked`: `COLD_WHY_HEADER`) and `tools_removed`. */
export type RunNote = { spareWhy?: SpareWhy; coldWhy?: string; coldAsked?: boolean; toolsRemoved?: KeptFreshWhy; launchDiffers?: string; boot?: RunBoot }

/** The kept table's word for an end, as `cold_why` takes it: always a code its strict schema knows, or the Worker would refuse the run's end. */
export const coldCode = (why: string) => why.replace(/[^a-z]+/g, '_').slice(0, 40)

export type RunNotes = {
  /** The run's note (made on first ask). */
  of(run: object): RunNote
  /** Notes whether the run's `POST /runs` asked for its `cold_why`. */
  asked(run: object, req: IncomingMessage): void
  /**
   * `kept.take` for this run's start, setting what it took as `run.taken` at once (so a throw later in here leaves it with
   * the run, to be ended), and writing into its note why a spare that was there wasn't taken (and the launch fields
   * that differed, for a spare or a kept process refused for another launch), or, for a chat's
   * first run (no resume, no `expect`, a message) that found none, why there was none; for any run that took nothing, why
   * (`coldWhy`); and on the container's first run, how it came up.
   */
  take(
    kept: KeptTable,
    run: { taken: KeptProcess | SpareProcess | null },
    config: RunConfig,
    protocol: number,
    keep: boolean,
    accept: { kept: boolean; spare: boolean },
  ): void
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
    asked: (run, req) => void (of(run).coldAsked = req.headers[COLD_WHY_HEADER] !== undefined),
    take(kept, run, config, protocol, keep, accept) {
      const note = of(run)
      let unnamed = false
      const taken = (run.taken = kept.take(config, protocol, keep, accept, (why, differs) => {
        if (why === undefined) unnamed = true
        else if (why !== null) note.spareWhy = why
        if (differs !== undefined) note.launchDiffers = differs
      }))
      // Read whatever comes of the take: an end from before a process that served is no later run's reason.
      const [ended, setupFailed] = [kept.takeEnded(config.chatId), deps.setupFailed(config.chatId)]
      if (taken === null) {
        note.coldWhy = setupFailed ? 'setup_failed' : coldCode(ended ?? 'none')
        if (note.spareWhy === undefined && !unnamed && deps.sessionPrestart === true && !config.resume && config.expect === null && config.prompt !== '') note.spareWhy = setupFailed ? 'setup_failed' : 'none'
      }
      if (!bootReported && deps.boot !== undefined) {
        bootReported = true
        note.boot = { ...deps.boot(), up_ms: Math.round(process.uptime() * 1000) }
      }
    },
  }
}
