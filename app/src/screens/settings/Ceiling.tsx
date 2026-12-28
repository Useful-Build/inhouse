// Settings > Actions and limits: the ceiling. Every action the Inhouse agent could take in a built-in tool, grouped by tool:
// its name, one quiet line of limits, an Edit button and a switch. The switch saves at once (turning off asks first);
// Edit opens the limits in place with help text only while editing. Who approves is a fixed fact, never a control.
// Admins edit; a Member never reads it (route 150 refuses them, and the menu leaves the page out).
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import type { AgentErrorCode, CeilingList, CeilingRow, CeilingValues } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { CONFLICT } from '../../../shared/contract/error-codes'
import { useUi } from '../../state/store'
import { useLiveRead } from '../../state/store-hooks'
import { Button, Icon, LogoTile, Switch } from '../../ui'
import { Confirm } from '../../ui/fields'
import { LoadError } from '../../ui/retry'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { useControlSize } from './control-size'
import { approvalFact, changeRefusal, changes, fieldsOf, limitParts, lowers, readValues, turnOffWords, valuesOf } from './ceiling-words'

type ListState = { status: 'loading' } | { status: 'error'; error: AgentErrorCode } | { status: 'ready'; list: CeilingList }

const editButtonId = (operation: string) => `ceiling-edit-button-${operation}`

/** The rows grouped by the tool they write to, in the order the server lists them. */
function byTool(items: CeilingRow[]): { tool: string; rows: CeilingRow[] }[] {
  const groups: { tool: string; rows: CeilingRow[] }[] = []
  for (const r of items) {
    const g = groups.find(x => x.tool === r.tool)
    if (g) g.rows.push(r)
    else groups.push({ tool: r.tool, rows: [r] })
  }
  return groups
}

export function Ceiling() {
  const role = useSyncExternalStore(agent.subscribe, () => agent.me()?.role ?? null)
  const go = useUi(s => s.go)
  const showToast = useUi(s => s.showToast)
  // Route 150 refuses a member; before `me()` answers, nothing.
  const reads = role !== null && role !== 'member'
  const [state, setState] = useState<ListState>({ status: 'loading' })
  const [editing, setEditing] = useState<string | null>(null)
  const [turningOff, setTurningOff] = useState<CeilingRow | null>(null)
  const [busy, setBusy] = useState(false)
  // The row whose editor just closed: its Edit button takes the focus back once the editor is gone.
  const returnTo = useRef<string | null>(null)
  const closeEditor = (operation: string) => { returnTo.current = operation; setEditing(null) }
  useEffect(() => {
    if (editing === null && returnTo.current !== null) document.getElementById(editButtonId(returnTo.current))?.focus()
    returnTo.current = null
  }, [editing])

  // A read behind a list already shown (a change elsewhere, a catch-up before the network is back) that fails leaves the
  // list as it is: only a page with nothing to show says it couldn't load.
  const read = useCallback(() => agent.ceiling().then(list => setState({ status: 'ready', list }), (e: unknown) => {
    console.warn('Inhouse: could not read the action limits.', e)
    setState(s => (s.status === 'ready' ? s : { status: 'error', error: e instanceof AgentError ? e.code : 'unknown' }))
  }), [])
  // Read again when another Admin changes a limit; never under an open editor or a save (its row keeps the rev it was read at).
  useLiveRead(['permissions'], read, { on: reads, hold: editing !== null || turningOff !== null || busy })

  /** The row as the server has it now, in the list. */
  const put = (row: CeilingRow) => setState(s => (s.status === 'ready' ? { status: 'ready', list: { ...s.list, items: s.list.items.map(i => (i.operation === row.operation ? row : i)) } } : s))

  /** Saves the whole row at the rev read; a stale save shows the row as it is now. Resolves true when it was saved. */
  const save = async (row: CeilingRow, next: CeilingValues, said: string): Promise<boolean> => {
    setBusy(true)
    try {
      const saved = await agent.setCeiling(row.operation, { ...next, ifRev: row.rev })
      put(saved)
      showToast(said, { icon: 'check' })
      return true
    } catch (e) {
      const current = e instanceof AgentError && e.code === CONFLICT && e.current ? (e.current as unknown as CeilingRow) : null
      // A stale save without the row as it is now: read the list again, so the page never keeps the old values.
      if (current) put(current)
      else if (e instanceof AgentError && e.code === CONFLICT) void read()
      showToast(changeRefusal(e), { icon: 'info', tier: 'error' })
      return false
    } finally { setBusy(false) }
  }

  // A member has no menu entry for this page; a link to it says why it's empty.
  if (role === 'member') return <p role="note" className="mt-6 text-sm text-foreground-3">Only admins can view and change action limits. Ask an admin.</p>
  if (!reads) return null
  if (state.status === 'loading') return <p role="status" className="mt-6 text-sm text-muted-foreground">Loading actions and limits.</p>
  if (state.status === 'error') return <LoadError what="actions and limits" error={state.error} onRetry={() => { setState({ status: 'loading' }); void read() }} />
  const { list } = state
  const editable = list.can.edit
  return (
    <div>
      <p className="m-0 mt-1 text-base text-pretty text-muted-foreground">What your Inhouse agent may change in Shopify and Slack, and how much.</p>
      {byTool(list.items).map(g => {
        const on = g.rows.filter(r => r.enabled).length
        const id = `ceiling-${g.tool.toLowerCase()}`
        return (
          <section key={g.tool} aria-labelledby={id} className="mt-8">
            <div className="mb-2.5 flex items-center gap-2.5">
              <LogoTile k={g.tool.toLowerCase()} size="sm" />
              <h2 id={id} className="m-0 text-base font-semibold">{g.tool}</h2>
              <span className="text-sm text-muted-foreground">{on} of {g.rows.length} on</span>
            </div>
            <ul aria-labelledby={id} className="m-0 list-none rounded-2xl border border-border bg-card px-5 py-0">
              {g.rows.map((r, i) => {
                const fact = approvalFact(r)
                const open = editing === r.operation
                return (
                  <li key={r.operation} data-ceiling={r.operation} className={cn('py-3.5', i > 0 && 'border-t border-divider')}>
                    <div className="flex items-center gap-3.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-base font-medium wrap-anywhere">{r.title}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-pretty text-muted-foreground">
                          {!r.enabled && <span className="font-strong text-foreground-2">Off</span>}
                          <span>{limitParts(r).join(' · ')}</span>
                          {fact.short && <span className="rounded-full bg-fill px-2 py-0.5 text-xs text-foreground-2">{fact.short}</span>}
                        </div>
                      </div>
                      {editable && (
                        <Button variant="ghost" size="sm" id={editButtonId(r.operation)} aria-expanded={open} aria-controls={open ? `ceiling-edit-${r.operation}` : undefined} aria-label={`Edit limits: ${r.title}`} onClick={() => setEditing(open ? null : r.operation)}>
                          <Icon name="edit" size={16} />Edit limits
                        </Button>
                      )}
                      <Switch on={r.enabled} label={r.title} onChange={editable && !busy ? () => {
                        if (r.enabled) setTurningOff(r)
                        else void save(r, { ...valuesOf(r), enabled: true }, `${r.title} is on.`)
                      } : undefined} />
                    </div>
                    {open && <Editor key={`${r.operation}|${r.rev}`} row={r} busy={busy} onClose={() => closeEditor(r.operation)} onSave={next => save(r, next, `Saved changes to ${r.title}.`).then(ok => { if (ok) closeEditor(r.operation) })} />}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      <p className="m-0 mt-7 text-sm text-muted-foreground">
        Connected tools are set on each tool&apos;s page.{' '}
        <Button variant="link" size="sm" className="h-auto p-0 text-sm" onClick={() => go('apps')}>Open Connectors</Button>
      </p>
      {turningOff && (
        <Confirm label={`Turn off “${turningOff.title}”?`} title={`Turn off “${turningOff.title}”?`} action="Turn off" onCancel={() => setTurningOff(null)}
          onConfirm={() => { const r = turningOff; setTurningOff(null); void save(r, { ...valuesOf(r), enabled: false }, `${r.title} is off.`) }}>
          {turnOffWords(turningOff)}
        </Confirm>
      )}
    </div>
  )
}

/** One action's limits, in place under its row: each field with its help line, who approves (a fact), Cancel and Save. */
function Editor({ row, busy, onClose, onSave }: { row: CeilingRow; busy: boolean; onClose: () => void; onSave: (next: CeilingValues) => Promise<void> }) {
  const [typed, setTyped] = useState<Partial<Record<keyof CeilingValues, string>>>({})
  const [error, setError] = useState<{ key: keyof CeilingValues | null; text: string } | null>(null)
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  const prev = valuesOf(row)
  const next = readValues(row, row.enabled, typed)
  const changed = 'ok' in next && changes(prev, next.ok)
  const submit = () => {
    if ('error' in next) return setError({ key: next.key, text: next.error })
    if (!changed) return onClose()
    setError(null)
    void onSave(next.ok)
  }
  const fact = approvalFact(row)
  const size = useControlSize()
  return (
    <form id={`ceiling-edit-${row.operation}`} className="mt-3.5 flex flex-col gap-3.5 rounded-xl bg-muted p-4" onSubmit={e => { e.preventDefault(); submit() }}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className="flex flex-wrap gap-x-6 gap-y-3.5">
        {fieldsOf(row).map((f, i) => {
          const text = typed[f.key] ?? f.shown(row[f.key])
          // A money field reads back what's typed as the amount it saves ("= $500.50"), so "1,500" can't pass for 1.5.
          const preview = f.preview?.(text) ?? null
          const bad = error?.key === f.key
          return (
            <div key={f.key} className="flex min-w-0 grow basis-55 flex-col gap-1.5">
              <Label htmlFor={`ceiling-${row.operation}-${f.key}`} className="text-sm font-strong text-foreground-2">{f.label}</Label>
              <div className="flex items-center gap-2">
                <Input ref={i === 0 ? first : undefined} id={`ceiling-${row.operation}-${f.key}`} inputMode={f.decimals ? 'decimal' : 'numeric'} autoComplete="off" spellCheck={false} value={text}
                  aria-invalid={bad ? true : undefined} aria-describedby={bad ? `ceiling-${row.operation}-${f.key}-error ceiling-${row.operation}-${f.key}-help` : `ceiling-${row.operation}-${f.key}-help`}
                  onChange={e => { setTyped(t => ({ ...t, [f.key]: e.target.value })); setError(null) }}
                  size={size.field} className="w-32" />
                {f.suffix && <span className="text-sm text-muted-foreground">{f.suffix}</span>}
              </div>
              <p id={`ceiling-${row.operation}-${f.key}-help`} className="m-0 text-sm text-pretty text-muted-foreground">{f.help}</p>
              {preview && <p aria-live="polite" className="m-0 text-sm text-foreground-3">{preview}</p>}
              {bad && <p id={`ceiling-${row.operation}-${f.key}-error`} role="alert" className="m-0 text-sm text-destructive-text">{error.text}</p>}
            </div>
          )
        })}
      </div>
      <p className="m-0 flex items-start gap-2 text-sm text-pretty text-foreground-3"><Icon name="info" size={16} className="mt-0.5 flex-none" />{fact.long}</p>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {'ok' in next && lowers(prev, next.ok) && (
          <p role="note" className="m-0 mr-auto flex items-start gap-2 text-sm text-pretty text-foreground-3"><Icon name="error" size={16} className="mt-0.5 flex-none" />Lowering a limit or turning this off removes existing auto-approvals for this action. People will be asked again.</p>
        )}
        <Button variant="outline" {...size.button} type="button" onClick={onClose}>Cancel</Button>
        <Button {...size.button} type="submit" disabled={busy || ('ok' in next && !changed)}>Save changes</Button>
      </div>
    </form>
  )
}
