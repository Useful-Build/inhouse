// Step 3: review the tools, the one review for every connect (on connect, and after it when the server adds or changes a
// tool, or a sign-in again starts a new generation). The tools are in the Permissions tab's groups and rows, each at
// where Confirm would leave it untouched (levels.ts `reviewStart`: on connect the hub's start, read-only tools Always
// allow and writes Needs approval or Blocked; after it, what was confirmed at this definition, else Needs approval) until
// the Admin picks another level, one tool or a whole group at a time; Confirm applies exactly what the rows show. A row
// says why it is back (a tool the server added, or one whose text changed). A tool the hub left out is named under them
// with why, and tools past what a connection holds are counted. Each row opens to the exact text the agent reads; closed,
// it shows the description on one line, as plain text (ToolDescription). Confirm sits in a footer that stays in view.
import { useId, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { display } from '../../../state/display'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { Button } from '../../../ui'
import type { ConnectionTool } from '../../../agent/types'
import { rejectedTools, startTally } from './flow'
import { notStoredText, refusalText } from './words'
import { toolTitle } from '../tool-text'
import { PermissionGroup, WritesConfirm } from '../page/Permissions'
import { reviewGroups, turnsOnWrites } from '../page/levels'
import type { Change, Level, Picks } from '../page/levels'

/** The footer: the tally, when the list was taken, and Confirm. */
function Footer({ tally: line, takenAtMs, busy, disabled, onConfirm }: { tally: string; takenAtMs: number | null; busy: boolean; disabled: boolean; onConfirm: () => void }) {
  return (
    // Sticky to the bottom of the page's scroller, so Confirm is in view however long the list is.
    <div data-review-footer className="sticky bottom-0 z-raised flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-divider bg-card px-4.5 py-3.5">
      <span aria-live="polite" className="min-w-0 flex-1 basis-40 text-sm text-muted-foreground">
        {line}
        {takenAtMs !== null && ` · Taken ${fmtDayWord(takenAtMs, Date.now(), display())} at ${fmtTime(takenAtMs, display())}`}
      </span>
      <Button size="lg" className="w-full sm:w-auto" disabled={busy || disabled} onClick={onConfirm}>Confirm and connect</Button>
    </div>
  )
}

/** The tools the hub left out, each named with why, and how many the server listed past what one connection holds. */
function LeftOut({ tools, notStored }: { tools: ConnectionTool[]; notStored: number }) {
  const id = useId()
  return (
    <>
      {tools.length > 0 && (
        <section aria-labelledby={id} data-left-out>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t border-divider px-4.5 pt-3.5 pb-1.5 text-sm">
            <h3 id={id} className="font-semibold">Left out <span className="font-normal text-muted-foreground">{tools.length}</span></h3>
            <span className="ml-auto text-muted-foreground">Not used</span>
          </div>
          <ul className="m-0 list-none p-0 pb-1.5">
            {tools.map(t => (
              <li key={t.name} data-rejected={t.name} data-why={t.rejectedWhy ?? ''} className="px-4.5 py-2.5">
                <div className="line-clamp-2 text-base font-strong wrap-anywhere">{toolTitle(t)}</div>
                <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{refusalText(t.rejectedWhy)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {notStored > 0 && <p data-not-stored className="m-0 border-t border-divider px-4.5 py-3 text-sm text-pretty text-muted-foreground">{notStoredText(notStored)}</p>}
    </>
  )
}

/** The leak guard's one choice at connect: whether another tool's data may go to this one (route 164). */
export type TrustChoice = { trusted: boolean; onChange: (trusted: boolean) => void }

function TrustRow({ name, choice, busy }: { name: string; choice: TrustChoice; busy: boolean }) {
  const id = useId()
  return (
    <div data-trust className="flex items-start gap-3.5 border-t border-divider px-4.5 py-3.5">
      <Checkbox id={id} className="mt-0.5" checked={choice.trusted} disabled={busy} onCheckedChange={v => choice.onChange(v === true)} aria-describedby={`${id}-hint`} />
      <div className="min-w-0 flex-1 text-sm">
        <label htmlFor={id} className="font-strong">Trust with other tools' data</label>
        <p id={`${id}-hint`} className="mt-0.5 text-pretty text-muted-foreground">Lets your Inhouse agent send {name} what it reads in your other tools. Left off, that data never goes to {name}.</p>
      </div>
    </div>
  )
}

/**
 * The review: each tool in the Permissions tab's groups with its rows and menus (PermissionGroup), each at its start
 * until the Admin picks another level for it or for its whole group. Confirm sends exactly what the rows show (levels.ts
 * `reviewConfirm`: on connect, the hub's defaults when nothing moved). Always allow on a write asks first, as on the tab.
 */
export function ToolReview({ name, tools, notStored, manifest, picks, onPick, trust, takenAtMs, busy, onConfirm }: {
  name: string; tools: ConnectionTool[]
  /** How many tools the server listed past what one connection holds. */
  notStored: number
  /** The classes are a reviewed manifest's; false: each tool describes itself. */
  manifest: boolean
  /** The levels picked so far, and a new pick (one row or a group). */
  picks: Picks; onPick: (changes: Change[]) => void
  /** A catalog tool's trust choice (an Admin's; Confirm sets it); null: not offered here. */
  trust: TrustChoice | null
  takenAtMs: number | null; busy: boolean; onConfirm: () => void
}) {
  const [asking, setAsking] = useState<Change[] | null>(null)
  const { read, write } = reviewGroups(tools, picks)
  const rows = [...read, ...write]
  const total = rows.length
  const count = (l: Level) => rows.filter(r => r.level === l).length
  const pick = (changes: Change[]) => {
    if (changes.length === 0) return
    if (turnsOnWrites(changes).length > 0) setAsking(changes)
    else onPick(changes)
  }
  return (
    <div className="mt-2">
      {/* Clipped, not hidden: an overflow-hidden box would hold the sticky footer inside it. */}
      <div className="overflow-clip rounded-xl border border-border">
        <div className="px-4.5 pt-4 pb-3.5">
          <h3 className="text-md font-semibold">{total === 1 ? `Review the 1 tool ${name} offers` : `Review the ${total} tools ${name} offers`}</h3>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
            {manifest ? '' : 'This tool describes itself. '}Choose when your Inhouse agent can use each tool. You can change it later on the tool's page.
          </p>
        </div>
        {read.length > 0 && <PermissionGroup flush kind="read" rows={read} admin busy={busy} onPick={pick} />}
        {write.length > 0 && <PermissionGroup flush kind="write" rows={write} admin busy={busy} onPick={pick} />}
        <LeftOut tools={rejectedTools(tools)} notStored={notStored} />
        {trust !== null && <TrustRow name={name} choice={trust} busy={busy} />}
        <Footer tally={startTally(count('allow'), count('approve'), count('blocked'))} takenAtMs={takenAtMs} busy={busy} disabled={total === 0} onConfirm={onConfirm} />
      </div>
      {asking !== null && <WritesConfirm changes={asking} name={name} onCancel={() => setAsking(null)} onConfirm={() => { onPick(asking); setAsking(null) }} />}
    </div>
  )
}
