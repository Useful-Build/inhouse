// A settings field (a name, an amount): saved on Enter or when it loses focus, once it checks out. Escape puts the saved value
// back, and a wrong one says why under the field and isn't saved.
import { useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { agent } from '../../agent'
import { Input } from '@/components/ui/input'
import { checkField } from './content'
import type { FieldType, Row } from './content'
import { useControlSize } from './control-size'
import { sayWhenSaved } from './saved'
import { tell } from './write'

/** An amount is short and reads from the right, like any figure in a column. */
const isAmount = (type: FieldType) => type === 'money' || type === 'jobBudget'
const fieldProps = (row: Row, type: FieldType, disabled: boolean, size: 'default' | 'sm'): ComponentProps<typeof Input> =>
  ({ type: 'text', size, 'aria-label': row.title, disabled, autoComplete: 'off', spellCheck: false, className: isAmount(type) ? 'w-27 text-right tabular-nums' : 'w-54 max-w-full' })

export function TypedField({ row, type, disabled }: { row: Row; type: FieldType; disabled: boolean }) {
  const [draft, setDraft] = useState(row.value)
  const [error, setError] = useState<string | null>(null)
  // The write on its way, by number (0: none). Each save and each keystroke takes a new number, so an answer to an older
  // write changes nothing the person has typed or been told since.
  const seq = useRef(0)
  const [pending, setPending] = useState(0)
  // The value the write put in at once and the one it takes back to. Once the person has typed over a write on its way,
  // either showing up as the saved value is the agent's own doing, not a change from outside: the typed text stays, even
  // when the rollback and the write's end land in one render (`pending` is already 0 then).
  const sent = useRef<{ to: string; from: string } | null>(null)
  const [ignored, setIgnored] = useState<ReadonlySet<string> | null>(null)
  // The saved value as last rendered, for the write's end to read (its closure holds the one from when it was sent).
  const shown = useRef(row.value)
  useLayoutEffect(() => { shown.current = row.value })
  // A change to the saved value from outside (Reset demo, another tab) shows, and the field keeps focus, so Enter can
  // save and stay in place. While a write is on its way, the change is the agent's own (the value put in at once, then
  // taken back): the field keeps what was typed. `null` asks for the saved value again.
  const [saved, setSaved] = useState<string | null>(row.value)
  if (saved !== row.value) {
    setSaved(row.value)
    if (ignored?.has(row.value)) {
      // The agent's own put-in or take-back over what was typed since: leave it be. The take-back seen, it is spent.
      if (!pending && row.value === sent.current?.from) setIgnored(null)
    }
    else if (!pending) { setDraft(row.value); setError(null); setIgnored(null) }
  }
  const common = fieldProps(row, type, disabled, useControlSize().field)
  const errorId = `field-error-${row.key}`
  const commit = () => {
    // An amount nobody has set is empty: passing through the field isn't an answer to check.
    if (draft === '' && row.value === '') { setError(null); return }
    const r = checkField(type, draft)
    if ('error' in r) { setError(r.error); return }
    setError(null)
    if (r.value === row.value) { setDraft(r.value); return }
    const mine = ++seq.current
    sent.current = { to: r.value, from: row.value }
    setIgnored(null)
    setPending(mine)
    const write = agent.setSetting(row.key!, r.value)
    tell(write, row)
    // Said once the write is saved, not while typing; the field shows the saved value, in its tidy form.
    sayWhenSaved(row.key!, write)
    const settle = () => setPending(p => p === mine ? 0 : p)
    write.then(() => {
      settle()
      // Saved: no take-back is coming, so a later change from outside is not the agent's own.
      setIgnored(null)
      if (seq.current === mine) setSaved(null)
    }, () => {
      settle()
      // The take-back came in its own render while the write was on its way: it is spent.
      if (shown.current === sent.current?.from) setIgnored(null)
      if (seq.current !== mine) return
      // A refusal was already told by the agent's own notice (or `tell`): the field shows the saved value again.
      setSaved(null)
    })
  }
  return (
    <div className="flex max-w-full flex-col items-end">
      <Input {...common} value={draft} inputMode={isAmount(type) ? 'decimal' : type === 'email' ? 'email' : undefined} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        onChange={e => {
          setDraft(e.target.value)
          setError(null)
          seq.current++
          if (pending && sent.current) setIgnored(new Set([sent.current.to, sent.current.from]))
        }}
        onBlur={commit} onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          else if (e.key === 'Escape' && (draft !== row.value || error)) { e.stopPropagation(); setDraft(row.value); setError(null) }
        }} />
      {/* Always in the page, so a refusal that appears is read out (a live region added with its text often isn't). A real
          box (not display: contents, which some browsers don't announce from) with no height while empty: the gap is the
          message's own margin. */}
      <div aria-live="polite" className="max-w-full">
      {error && (
        <p id={errorId} className="mx-0 mt-1.5 mb-0 w-55 max-w-full text-sm text-pretty text-destructive-text">
          {error}
        </p>
      )}
      </div>
    </div>
  )
}
