// The helpers a turn started, in words: the status line's while any of them works, each helper row's second line, and the
// steps row's once the turn ends (Wasim's pick 2026-12-13, version A). A helper's name is the main agent's own words for
// it (the server cleans and cuts them); everything else here is ours. Pure, so the words are tested without a page. Loaded
// with the helper rows, outside Today's first load.
import type { HelperWork } from '../../../shared/contract/runs'
import { THINKING } from './status'
import { elapsedText } from './task-clock'
import type { HelperInfo, LiveStep } from './view'

/** The kind word after a helper's name: what it does, never its internal name. */
export const WORK_WORDS: Readonly<Record<HelperWork, string>> = { reading: 'reading', files: 'working on files' }

const counted = (n: number) => `${n} ${n === 1 ? 'helper' : 'helpers'}`
export const isWorking = (h: HelperInfo): boolean => h.state === 'working'

/** The status line, closed: "3 helpers: Read refund reasons, Pull Klaviyo flows, Compare last 4 weeks", in start order. */
export function helpersNamed(hs: readonly HelperInfo[]): string {
  return `${counted(hs.length)}: ${hs.map(h => h.name).join(', ')}`
}

/** The status line, open: "3 helpers working", then "2 of 3 helpers working" as they finish; one alone, "1 helper working". */
export function helpersWorking(hs: readonly HelperInfo[]): string {
  const n = hs.filter(isWorking).length
  return n === hs.length ? `${counted(n)} working` : `${n} of ${counted(hs.length)} working`
}

/**
 * The steps row once the turn ended: `worked` ("Worked for 46s"), then "· 3 helpers" and ", 1 didn't finish" when any
 * failed; a stopped turn says "Stopped · 3 helpers". With no helper, `worked` alone.
 */
export function helpersSettled(worked: string, hs: readonly HelperInfo[], stopped: boolean): string {
  if (hs.length === 0) return worked
  if (stopped) return `Stopped · ${counted(hs.length)}`
  const failed = hs.filter(h => h.state === 'failed').length
  return `${worked} · ${counted(hs.length)}${failed > 0 ? `, ${failed} didn't finish` : ''}`
}

/**
 * A helper row's second line: a working helper's newest step (the server's words, "Thinking" before its first) and its
 * seconds so far (none in its first second); "Done" with how long it took; "Didn't finish"; "Stopped". The one step
 * timing the chat shows (DESIGN_APP.md), from the frames' times and the browser's clock (`now`). `words` says a step as
 * the status line does (step-data.ts `stepWords`: "Using a tool" names its tool).
 */
export function helperLine(h: HelperInfo, now: number, words: (s: LiveStep) => string = s => s.label): { text: string; secs: string | null } {
  switch (h.state) {
    case 'working': {
      const ms = now - h.startMs
      return { text: h.step === null ? THINKING : words(h.step), secs: ms < 1000 ? null : elapsedText(ms) }
    }
    case 'done': return { text: 'Done', secs: elapsedText(Math.max(1000, h.endMs - h.startMs)) }
    case 'failed': return { text: "Didn't finish", secs: null }
    case 'stopped': return { text: 'Stopped', secs: null }
  }
}
