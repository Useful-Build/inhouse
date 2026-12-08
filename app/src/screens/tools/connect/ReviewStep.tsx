// Step 3: review the tools. On connect (`DefaultsReview`) the lists are what the hub will set, in its own words
// (route 168's `start`): read-only tools Always allow, every other tool Needs approval, and Confirm applies exactly
// that. A tool the hub left out is named under them with why, and tools past what a connection holds are counted. After connect
// (`ReviewStep`, a changed or new tool) reads and writes are in two lists: only a read confirmed at this definition
// starts checked, so a new or changed tool is a read only when the team checks it. Each row opens to the exact text the agent reads: the stored description, word for word, and
// what the tool can be given. The text is the server's, so it shows as plain text, never as markup or a link.
import { useId, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'
import { display } from '../../../state/display'
import { fmtDayWord, fmtTime } from '../../../lib/format'
import { Button, Icon } from '../../../ui'
import type { ConnectionTool } from '../../../agent/types'
import { groupTools, startGroups, startTally, summaryOf, tally } from './flow'
import { notStoredText, refusalText } from './words'

/** A row's box: checked is a read. `locked`: a tool a reviewed manifest doesn't class a read can't be one (the hub refuses it). */
type Box = { checked: boolean; onCheck: (on: boolean) => void; locked: boolean }

function ToolRow({ tool, box, open, onOpen }: { tool: ConnectionTool; box: Box | null; open: boolean; onOpen: () => void }) {
  const id = useId()
  const hasArgs = Object.keys(tool.inputSchema).length > 0
  return (
    <li data-tool={tool.name} className={cn('flex items-start gap-3.5 px-4.5 py-2.5', open && 'bg-muted')}>
      {box !== null && <Checkbox id={`${id}-box`} className="mt-1" checked={box.checked} disabled={box.locked} onCheckedChange={v => box.onCheck(v === true)} aria-label={`${tool.name}: only reads`} />}
      <div className="min-w-0 flex-1">
        <div className="font-mono text-sm leading-snug font-strong wrap-anywhere">{tool.name}</div>
        {!open && <p className="mt-0.5 text-sm text-pretty whitespace-pre-line text-muted-foreground">{summaryOf(tool)}</p>}
        {tool.class === 'destructive' && <p data-destructive className="mt-0.5 text-sm text-warning-text">This tool can delete things.</p>}
        {tool.hidden === 'changed' && <p className="mt-0.5 text-sm text-warning-text">This tool changed since you last confirmed it. Read it again.</p>}
        {tool.added === true && tool.hidden === null && <p data-added className="mt-0.5 text-sm text-warning-text">The server added this tool since you last confirmed. It needs approval before each use.</p>}
        {open && (
          <div id={`${id}-text`} className="mt-2.5">
            <div className="mb-1.5 text-xs text-muted-foreground">What the agent reads</div>
            <pre data-model-text className="m-0 max-h-80 overflow-auto rounded-lg border border-border bg-card px-3.5 py-3 font-mono text-xs/relaxed wrap-anywhere whitespace-pre-wrap text-foreground-2" tabIndex={0}>{tool.description === '' ? '(no description)' : tool.description}</pre>
            {hasArgs && <>
              <div className="mt-3 mb-1.5 text-xs text-muted-foreground">What it can be given</div>
              <pre data-model-schema className="m-0 max-h-80 overflow-auto rounded-lg border border-border bg-card px-3.5 py-3 font-mono text-xs/relaxed whitespace-pre text-foreground-2" tabIndex={0}>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
            </>}
            {tool.readOnlyHint !== null && <p className="mt-2 text-xs text-muted-foreground">{tool.readOnlyHint ? 'The server says it only reads.' : 'The server says it can change things.'}</p>}
          </div>
        )}
      </div>
      <button type="button" aria-expanded={open} aria-controls={open ? `${id}-text` : undefined} aria-label={`${open ? 'Hide' : 'Show'} what the agent reads for ${tool.name}`}
        onClick={onOpen} className="mt-0.5 flex size-7 flex-none items-center justify-center rounded-md text-faint hover:bg-fill-hover focus-visible:bg-fill-hover">
        <Icon name={open ? 'expand_less' : 'expand_more'} size={18} />
      </button>
    </li>
  )
}

function Group({ title, hint, tools, boxOf, openName, onOpen }: {
  title: string; hint: string; tools: ConnectionTool[]; boxOf: (t: ConnectionTool) => Box | null; openName: string | null; onOpen: (name: string) => void
}) {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t border-divider px-4.5 pt-3.5 pb-1.5 text-sm">
        <h3 id={id} className="font-semibold">{title} <span className="font-normal text-muted-foreground">{tools.length}</span></h3>
        <span className="ml-auto text-muted-foreground">{hint}</span>
      </div>
      <ul className="m-0 list-none p-0 pb-1.5">
        {tools.map(t => <ToolRow key={t.name} tool={t} box={boxOf(t)} open={openName === t.name} onOpen={() => onOpen(t.name)} />)}
      </ul>
    </section>
  )
}

/** The footer: the tally, when the list was taken, and Confirm. */
function Footer({ tally: line, takenAtMs, busy, disabled, onConfirm }: { tally: string; takenAtMs: number | null; busy: boolean; disabled: boolean; onConfirm: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-divider px-4.5 py-3.5">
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
                <div className="font-mono text-sm leading-snug font-strong wrap-anywhere">{t.name}</div>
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

/** On connect: what the hub will set each tool to, with no boxes. Confirm applies exactly that (route 169's `defaults`). */
export function DefaultsReview({ name, tools, notStored, manifest, trust, takenAtMs, busy, onConfirm }: {
  name: string; tools: ConnectionTool[]
  /** How many tools the server listed past what one connection holds. */
  notStored: number
  /** The classes are a reviewed manifest's; false: each tool describes itself. */
  manifest: boolean
  /** A catalog tool's trust choice (an Admin's; Confirm sets it); null: not offered here. */
  trust: TrustChoice | null
  takenAtMs: number | null; busy: boolean; onConfirm: () => void
}) {
  const [openName, setOpenName] = useState<string | null>(null)
  const { on, ask, off, rejected } = startGroups(tools)
  const total = on.length + ask.length + off.length
  const toggle = (n: string) => setOpenName(o => (o === n ? null : n))
  const noBox = () => null
  return (
    <div className="mt-2">
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="px-4.5 pt-4 pb-3.5">
          <h3 className="text-md font-semibold">{total === 1 ? `Review the 1 tool ${name} offers` : `Review the ${total} tools ${name} offers`}</h3>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
            {manifest ? '' : 'This tool describes itself. '}Read-only tools are always allowed. Every other tool needs approval before each use. An admin can change that from the tool's page.
          </p>
        </div>
        {on.length > 0 && <Group title="Always allow" hint="Read-only" tools={on} boxOf={noBox} openName={openName} onOpen={toggle} />}
        {ask.length > 0 && <Group title="Needs approval" hint="An admin approves each use" tools={ask} boxOf={noBox} openName={openName} onOpen={toggle} />}
        {off.length > 0 && <Group title="Blocked" hint="Not used until an admin allows it" tools={off} boxOf={noBox} openName={openName} onOpen={toggle} />}
        <LeftOut tools={rejected} notStored={notStored} />
        {trust !== null && <TrustRow name={name} choice={trust} busy={busy} />}
        <Footer tally={startTally(on.length, ask.length, off.length)} takenAtMs={takenAtMs} busy={busy} disabled={total === 0} onConfirm={onConfirm} />
      </div>
    </div>
  )
}

/** After connect (a changed or new tool): the boxes decide which are reads. */
export function ReviewStep({ name, tools, notStored, manifest, start, marks, onMark, takenAtMs, busy, onConfirm }: {
  name: string; tools: ConnectionTool[]; notStored: number; manifest: boolean
  /** What each tool started as (the server's own hint): the two lists keep this grouping, so a row doesn't jump when its box is checked. */
  start: Record<string, boolean>; marks: Record<string, boolean>; onMark: (name: string, on: boolean) => void
  /** When the snapshot was taken (ms), or null. */
  takenAtMs: number | null; busy: boolean; onConfirm: () => void
}) {
  const [openName, setOpenName] = useState<string | null>(null)
  const { reads, writes, rejected } = groupTools(tools, start)
  const count = tally(tools, marks)
  const total = reads.length + writes.length
  const toggle = (n: string) => setOpenName(o => (o === n ? null : n))
  const boxOf = (t: ConnectionTool): Box => ({ checked: marks[t.name] === true, onCheck: on => onMark(t.name, on), locked: manifest && t.class !== 'read' })
  return (
    <div className="mt-2">
      <div className="overflow-hidden rounded-xl border border-border">
        <div className="px-4.5 pt-4 pb-3.5">
          <h3 className="text-md font-semibold">{total === 1 ? `Review the 1 tool ${name} offers` : `Review the ${total} tools ${name} offers`}</h3>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">Check the ones that only read. The rest are writes, and a write always asks an admin first.</p>
        </div>
        {reads.length > 0 && <Group title="Reads" hint="Uncheck any that can change something" tools={reads} boxOf={boxOf} openName={openName} onOpen={toggle} />}
        {writes.length > 0 && <Group title="Writes" hint="Always ask an admin" tools={writes} boxOf={boxOf} openName={openName} onOpen={toggle} />}
        <LeftOut tools={rejected} notStored={notStored} />
        <Footer tally={`${count.reads} ${count.reads === 1 ? 'read' : 'reads'}, ${count.writes} ${count.writes === 1 ? 'write' : 'writes'}`} takenAtMs={takenAtMs} busy={busy} disabled={total === 0} onConfirm={onConfirm} />
      </div>
    </div>
  )
}
