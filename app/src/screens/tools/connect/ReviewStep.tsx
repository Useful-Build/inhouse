// The review of a connector's actions after it's connected (a first connect takes the hub's defaults with no review): when
// the server adds or changes an action, or an Admin moves it to new details. One action that changed gets its own question
// (`ChangeReview`): what it says now, then Use the new version or Block it. More than one gets the list (`ToolReview`), in
// the Permissions tab's groups and rows, each at where Confirm would leave it untouched (levels.ts `reviewStart`: what was
// confirmed at this definition, else Ask first) until the Admin picks another level, one action or a whole group at a time;
// Confirm applies exactly what the rows show. New actions that only read can be allowed together by name, so nobody has to
// allow the new writes beside them in Changes to get there. A row says why it is back (an action the server added, or one whose text
// changed). An action the hub left out is named under them with why, and actions past what a connection holds are counted.
// Each row opens to the exact text the agent reads. Confirm sits in a footer that stays in view.
import { useId, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { display } from '../../../state/display'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { Button } from '../../../ui'
import type { ConnectionTool } from '../../../agent/types'
import { Foot } from './ConnectDialog'
import { rejectedTools, startTally } from './flow'
import { notStoredText, refusalText } from './words'
import { readableText, toolTitle } from '../../../../shared/tool-text'
import { AllowNewReads, PermissionGroup, WritesConfirm } from '../page/Permissions'
import { BULK, SPENDS, reviewGroups, reviewStart, turnsOnWrites } from '../page/levels'
import type { Change, Level, Picks } from '../page/levels'

/** The footer: the tally, when the list was taken, and Confirm. */
function Footer({ tally: line, takenAtMs, busy, disabled, onConfirm }: { tally: string; takenAtMs: number | null; busy: boolean; disabled: boolean; onConfirm: () => void }) {
  return (
    // Sticky to the bottom of the page's scroller, so Confirm is in view however long the list is.
    <div data-review-footer className="sticky bottom-0 z-raised flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-divider bg-window-surface px-4.5 py-3.5">
      <span aria-live="polite" className="min-w-0 flex-1 basis-40 text-sm text-muted-foreground">
        {line}
        {takenAtMs !== null && ` · Taken ${fmtDayWord(takenAtMs, Date.now(), display())} at ${fmtTime(takenAtMs, display())}`}
      </span>
      <Button size="lg" disabled={busy || disabled} onClick={onConfirm}>Confirm and connect</Button>
    </div>
  )
}

/** The actions the hub left out, each named with why, and how many the server listed past what one connection holds. */
function LeftOut({ tools, notStored }: { tools: ConnectionTool[]; notStored: number }) {
  const id = useId()
  return (
    <>
      {tools.length > 0 && (
        <section aria-labelledby={id} data-left-out>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t border-divider px-4.5 pt-3.5 pb-1.5 text-sm">
            <h3 id={id} className="font-medium">Left out <span className="font-normal text-muted-foreground">{tools.length}</span></h3>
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

/**
 * The review: each action in the Permissions tab's groups with its rows and switches (PermissionGroup), each at its start
 * until the Admin picks another level for it or for its whole group. Confirm sends exactly what the rows show (levels.ts
 * `reviewConfirm`: on connect, the hub's defaults when nothing moved). Always allow on a write asks first, as on the tab.
 */
export function ToolReview({ name, tools, notStored, manifest, picks, onPick, takenAtMs, busy, onConfirm }: {
  name: string; tools: ConnectionTool[]
  /** How many actions the server listed past what one connection holds. */
  notStored: number
  /** The classes are a reviewed manifest's; false: each action describes itself. */
  manifest: boolean
  /** The levels picked so far, and a new pick (one row or a group). */
  picks: Picks; onPick: (changes: Change[]) => void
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
    <div className="mt-4.5">
      {/* Clipped, not hidden: an overflow-hidden box would hold the sticky footer inside it. */}
      <div className="overflow-clip rounded-2xl border border-border">
        <div className="px-4.5 pt-4 pb-3.5">
          <h3 className="text-md font-medium">{total === 1 ? `Review the 1 action ${name} offers` : `Review the ${total} actions ${name} offers`}</h3>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
            {manifest ? '' : `${name} describes its own actions. `}Choose when Inhouse can use each one. You can change it later on its page.
          </p>
          <AllowNewReads rows={rows} manifest={manifest} name={name} busy={busy} className="mt-3" onAllow={onPick} />
        </div>
        {read.length > 0 && <PermissionGroup flush kind="read" rows={read} admin busy={busy} onPick={pick} />}
        {write.length > 0 && <PermissionGroup flush kind="write" rows={write} admin busy={busy} onPick={pick} />}
        <LeftOut tools={rejectedTools(tools)} notStored={notStored} />
        <Footer tally={startTally(count('allow'), count('approve'), count('blocked'))} takenAtMs={takenAtMs} busy={busy} disabled={total === 0} onConfirm={onConfirm} />
      </div>
      {asking !== null && <WritesConfirm changes={asking} manifest={manifest} name={name} onCancel={() => setAsking(null)} onConfirm={() => { onPick(asking); setAsking(null) }} />}
    </div>
  )
}

/**
 * The one changed action this review is about, or null when the list is needed: more than one changed, an older record has
 * one nobody has reviewed yet, or the action was blocked before (nothing would start using it).
 */
export function oneChange(tools: readonly ConnectionTool[]): ConnectionTool | null {
  const changed = tools.filter(t => t.hidden === 'changed')
  const unseen = tools.some(t => t.hidden === null && t.mode === 'new')
  return changed.length === 1 && !unseen && reviewStart(changed[0]!, false) === 'ask' ? changed[0]! : null
}

const PRE = 'm-0 mt-1 max-h-60 overflow-auto font-mono text-xs/relaxed text-foreground-2'

/**
 * One action whose text or inputs changed: what it says now, whole, then the answer. The hub keeps no copy of what it said
 * before, so only the new text shows. The new version starts at Ask first, whatever the old one was at.
 */
export function ChangeReview({ tool, heading, busy, notice, onUse, onBlock }: {
  tool: ConnectionTool; heading: RefObject<HTMLHeadingElement | null>; busy: boolean
  /** Why the last answer didn't save. */
  notice: ReactNode
  onUse: () => void; onBlock: () => void
}) {
  const [whole, setWhole] = useState(false)
  const title = toolTitle(tool)
  const text = readableText(tool.description)
  const schema = tool.inputSchema ?? {}
  return (
    <div data-change={tool.name}>
      <h2 ref={heading} tabIndex={-1} className="text-pretty wrap-anywhere outline-none">"{title}" changed</h2>
      <p className="mt-1.5 text-base leading-prose text-pretty text-muted-foreground">Its description or inputs are new. Check that it still does what you expect. It asks first until you change that.</p>
      <div className="mt-4.5 flex flex-col gap-3 rounded-plugin-well bg-tile p-4 text-base">
        <div>
          <p className="text-sm text-muted-foreground">Now</p>
          <p data-change-now className="whitespace-pre-line wrap-anywhere">{text === '' ? 'It has no description.' : text}</p>
        </div>
        {tool.class === 'destructive' && <p data-destructive className="text-sm text-destructive-text">Can delete things</p>}
        {tool.spends === true && <p data-spends className="text-sm text-warning-text">{SPENDS}</p>}
        {tool.bulk === true && <p data-bulk className="text-sm text-warning-text">{BULK}</p>}
        <div>
          <Button variant="link" className="text-brand hover:text-brand-text" aria-expanded={whole} onClick={() => setWhole(w => !w)}>{whole ? 'Hide the full text' : 'See the full text'}</Button>
          {whole && (
            <>
              <p className="mt-2 text-xs text-muted-foreground">What your agent reads <span className="font-mono">{tool.name}</span></p>
              <pre data-model-text tabIndex={0} className={`${PRE} wrap-anywhere whitespace-pre-wrap`}>{tool.description === '' ? '(no description)' : tool.description}</pre>
              {Object.keys(schema).length > 0 && (
                <>
                  <p className="mt-3 text-xs text-muted-foreground">What it can be given</p>
                  <pre data-model-schema tabIndex={0} className={`${PRE} whitespace-pre`}>{JSON.stringify(schema, null, 2)}</pre>
                </>
              )}
            </>
          )}
        </div>
      </div>
      {notice}
      <Foot>
        <Button variant="ghost" size="lg" className="text-destructive-text hover:text-destructive-text" disabled={busy} onClick={onBlock}>Block it</Button>
        <Button size="lg" disabled={busy} onClick={onUse}>Use the new version</Button>
      </Foot>
    </div>
  )
}
