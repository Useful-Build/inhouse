// What Check for updates says, apart from React so a test can pin each line: one line for a tool with something to say,
// and the sentence over them. The counts are the hub's; no line claims more than they do.
import type { ConnectionCheckChanges } from '../../../shared/contract/connections'
import { listNames } from '../../state/derive'
import type { Outcome, UpdateRun } from './updates'

const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const nothing = (c: ConnectionCheckChanges): boolean => c.added + c.updated + c.removed === 0

export interface UpdateLine {
  text: string
  warn: boolean
  /** View and Review open its Permissions; Try again checks this one again. */
  action: 'View' | 'Review' | 'Try again'
  /** The same on its card, in a word or two. */
  short: string
}

function newWords(all: number, ask: number): string {
  if (ask === 0) return `${some(all, 'new read', 'new reads')}. Inhouse can use ${all === 1 ? 'it' : 'them'} now.`
  const asks = ask < all
    ? `${ask} ${ask === 1 ? 'asks' : 'ask'} first until you choose.`
    : `${all === 1 ? 'It asks' : all === 2 ? 'Both ask' : 'All ask'} first until you choose.`
  return `${some(all, 'new action', 'new actions')}. ${asks}`
}

function updatedWords(all: number, ask: number): string {
  const rest = ask === 0
    ? all === 1 ? 'It keeps the permission you gave it.' : 'They keep the permissions you gave them.'
    : ask < all ? `${ask} ${ask === 1 ? 'asks' : 'ask'} first now.` : `${all === 1 ? 'It asks' : 'They ask'} first now.`
  return `${some(all, 'updated action', 'updated actions')}. ${rest}`
}

/** A tool's line in the results, or null when it has nothing to say: no change, or a check that came with no counts. */
export function lineOf(o: Outcome): UpdateLine | null {
  if (o.kind === 'failed') {
    return { text: o.silent ? "Didn't answer. Inhouse tries again when it needs it." : "We couldn't check it.", warn: true, action: 'Try again', short: o.silent ? 'No answer' : 'Not checked' }
  }
  const c = o.changes
  if (c === undefined || nothing(c)) return null
  return {
    text: [
      c.added > 0 && newWords(c.added, c.addedAsk),
      c.updated > 0 && updatedWords(c.updated, c.updatedAsk),
      c.removed > 0 && `${some(c.removed, 'removed action', 'removed actions')}. Inhouse can't use ${c.removed === 1 ? 'it' : 'them'} now.`,
    ].filter(Boolean).join(' '),
    warn: false,
    action: c.addedAsk + c.updatedAsk > 0 ? 'Review' : 'View',
    short: c.added > 0 ? `${c.added} new` : c.updated > 0 ? `${c.updated} updated` : `${c.removed} removed`,
  }
}

const connectors = (n: number) => some(n, 'connector', 'connectors')

/** The panel's title, which counts only what answered, and the line under it. `when`: "just now", or a time once it is older. */
export function summaryOf(run: UpdateRun, when: string): { title: string; text: string } {
  const done = run.ids.filter(id => run.outcomes[id] !== undefined).length
  if (run.finishedAt === null) return { title: `Checking ${Math.min(done + 1, run.ids.length)} of ${connectors(run.ids.length)}`, text: 'You can keep working. Results show up here.' }
  const outcomes = run.ids.map(id => run.outcomes[id]!)
  const same = outcomes.filter(o => o.kind === 'checked' && o.changes !== undefined && nothing(o.changes)).length
  const failed = outcomes.filter(o => o.kind === 'failed').length
  const answered = outcomes.length - failed + run.moved.length
  const lines = [
    same > 0 && (same === outcomes.length && run.moved.length === 0 ? 'Nothing changed.' : `${same} ${same === 1 ? 'has' : 'have'} no changes.`),
    failed > 0 && answered > 0 && `${failed} couldn't be checked.`,
    run.moved.length > 0 && `${listNames(run.moved)} moved to Needs you.`,
    run.skipped.length > 0 && `${listNames(run.skipped)} ${run.skipped.length === 1 ? 'was' : 'were'} skipped because Inhouse has no access right now.`,
  ].filter(Boolean)
  return { title: answered > 0 ? `Checked ${connectors(answered)} ${when}` : `Couldn't check ${connectors(failed)} ${when}`, text: lines.join(' ') }
}
