// An action's limits behind its row's arrow: what they are, and for an Admin the form that changes them, in the same place.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { CeilingRow, CeilingValues } from '../../../agent/types'
import { Button } from '../../../ui'
import { RowFacts } from './ActionRows'
import { approvalFact, changes, fieldsOf, lowers, readValues, valuesOf } from './ceiling-words'
import { limitFacts } from './limit-words'

/** How many limit forms are open in a list: while one is, the list isn't read again, so what's typed is never swept away. */
export function useOpenForms(): { typing: boolean; onForm: (by: 1 | -1) => void } {
  const [open, setOpen] = useState(0)
  const onForm = useCallback((by: 1 | -1) => setOpen(n => n + by), [])
  return { typing: open > 0, onForm }
}

/** `onSave` resolves true once saved, which closes the form. Absent: the limits are read. `onForm`: the list's `useOpenForms`. */
export function Limits({ row, busy, onSave, onForm }: { row: CeilingRow; busy: boolean; onSave?: ((next: CeilingValues) => Promise<boolean>) | undefined; onForm: (by: 1 | -1) => void }) {
  const [editing, setEditing] = useState(false)
  // The form just closed: the button that opened it takes the focus back.
  const edit = useRef<HTMLButtonElement>(null)
  const back = useRef(false)
  useEffect(() => { if (!editing && back.current) { back.current = false; edit.current?.focus() } }, [editing])
  const close = () => { back.current = true; setEditing(false) }
  return (
    <div data-limits>
      {editing && onSave
        ? <LimitsForm key={row.rev} row={row} busy={busy} onForm={onForm} onClose={close} onSave={next => onSave(next).then(ok => { if (ok) close() })} />
        : <RowFacts facts={limitFacts(row)} action={onSave && <Button ref={edit} variant="outline" aria-label={`Edit limits: ${row.title}`} onClick={() => setEditing(true)}>Edit limits</Button>} />}
      <p data-approval-fact className="mt-3 mb-0 text-sm text-pretty text-muted-foreground">{approvalFact(row).long}</p>
    </div>
  )
}

function LimitsForm({ row, busy, onForm, onClose, onSave }: { row: CeilingRow; busy: boolean; onForm: (by: 1 | -1) => void; onClose: () => void; onSave: (next: CeilingValues) => Promise<void> }) {
  const [typed, setTyped] = useState<Partial<Record<keyof CeilingValues, string>>>({})
  const [error, setError] = useState<{ key: keyof CeilingValues; text: string } | null>(null)
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => { first.current?.focus() }, [])
  useEffect(() => { onForm(1); return () => onForm(-1) }, [onForm])
  const prev = valuesOf(row)
  const next = readValues(row, row.enabled, typed)
  const changed = 'ok' in next && changes(prev, next.ok)
  const submit = () => {
    if ('error' in next) return setError({ key: next.key, text: next.error })
    if (!changed) return onClose()
    setError(null)
    void onSave(next.ok)
  }
  return (
    <form data-limits-form={row.operation} className="rounded-xl bg-muted p-4" onSubmit={e => { e.preventDefault(); submit() }}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <div className="flex flex-wrap gap-x-6 gap-y-3.5">
        {fieldsOf(row).map((f, i) => {
          const id = `limit-${row.operation}-${f.key}`
          const text = typed[f.key] ?? f.shown(row[f.key])
          // A money field reads back what's typed as the amount it saves ("= $500.50"), so "1,500" can't pass for 1.5.
          const preview = f.preview?.(text) ?? null
          const bad = error?.key === f.key
          return (
            <div key={f.key} className="flex min-w-0 grow basis-55 flex-col gap-1.5">
              <Label htmlFor={id} className="text-sm font-strong text-foreground-2">{f.label}</Label>
              <div className="flex items-center gap-2">
                <Input ref={i === 0 ? first : undefined} id={id} inputMode={f.decimals ? 'decimal' : 'numeric'} autoComplete="off" spellCheck={false} value={text}
                  aria-invalid={bad ? true : undefined} aria-describedby={bad ? `${id}-error ${id}-help` : `${id}-help`}
                  onChange={e => { setTyped(t => ({ ...t, [f.key]: e.target.value })); setError(null) }}
                  size="sm" className="w-32" />
                {f.suffix && <span className="text-sm text-muted-foreground">{f.suffix}</span>}
              </div>
              <p id={`${id}-help`} className="m-0 text-sm text-pretty text-muted-foreground">{f.help}</p>
              {preview && <p aria-live="polite" className="m-0 text-sm text-foreground-3">{preview}</p>}
              {bad && <p id={`${id}-error`} role="alert" className="m-0 text-sm text-destructive-text">{error.text}</p>}
            </div>
          )
        })}
      </div>
      <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2">
        {'ok' in next && lowers(prev, next.ok) && <p role="note" className="m-0 mr-auto min-w-0 flex-1 basis-55 text-sm text-pretty text-muted-foreground">{row.always ? "Lowering a limit ends people's own auto-approvals under it. This stays on Always allow." : 'Lowering a limit ends the auto-approvals under it. People are asked again.'}</p>}
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || ('ok' in next && !changed)}>Save limits</Button>
      </div>
    </form>
  )
}
