// A typed settings field (an amount, an email), checked when it loses focus or on Enter.
import { useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { REASON, overCeilingText } from '../../../shared/contract/error-codes'
import { useUi } from '../../state/store'
import { Button } from '../../ui'
import { Input } from '@/components/ui/input'
import { checkField } from './content'
import type { FieldType, Row } from './content'
import { tell } from './write'

const FIELD = 'box-border h-9.5 w-55 max-w-full rounded-lg bg-card px-3.25 text-base text-foreground shadow-none focus-visible:border-foreground/45 focus-visible:shadow-halo focus-visible:ring-0 md:text-base'

export const fieldProps = (row: Row, disabled: boolean): ComponentProps<typeof Input> =>
  ({ type: 'text', 'aria-label': row.title, disabled, autoComplete: 'off', spellCheck: false, className: FIELD })

export function TypedField({ row, type, disabled }: { row: Row; type: FieldType; disabled: boolean }) {
  const [draft, setDraft] = useState(row.value)
  const [error, setError] = useState<string | null>(null)
  // The value the server refused as over the limit (a ceiling lowered since the page read it): the refusal offers the same
  // way to ask.
  const [refusedOver, setRefusedOver] = useState<string | null>(null)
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
  // save and stay in place. While a write is on its way, and when the change takes back a refused value, the change is the
  // agent's own (the value put in at once, then taken back): the field keeps what was typed, and the refusal stays.
  // `null` asks for the saved value again.
  const [saved, setSaved] = useState<string | null>(row.value)
  if (saved !== row.value) {
    setSaved(row.value)
    if (ignored?.has(row.value)) {
      // The agent's own put-in or take-back over what was typed since: leave it be. The take-back seen, it is spent.
      if (!pending && row.value === sent.current?.from) setIgnored(null)
    }
    else if (!pending && (refusedOver === null || saved !== refusedOver)) { setDraft(row.value); setError(null); setRefusedOver(null); setIgnored(null) }
  }
  const common = fieldProps(row, disabled)
  const errorId = `field-error-${row.key}`
  // A cap over the plan's limit (A3, mockup 3A) shows as it's typed, with a way to ask the Inhouse team to raise it.
  const over = row.limit !== undefined ? overCeilingText(row.limit, true) : null
  const commit = () => {
    // Refused and not changed since: leaving the field doesn't send the same value again.
    if (refusedOver !== null) return
    const r = checkField(type, draft, row.limit)
    if ('error' in r) { setError(r.error); return }
    setError(null)
    if (r.value === row.value) { setDraft(r.value); return }
    const mine = ++seq.current
    sent.current = { to: r.value, from: row.value }
    setIgnored(null)
    setPending(mine)
    const write = agent.setSetting(row.key!, r.value)
    tell(write, row)
    const settle = () => setPending(p => p === mine ? 0 : p)
    write.then(() => {
      settle()
      // Saved: no take-back is coming, so a later change from outside is not the agent's own.
      setIgnored(null)
      // Said once the write is saved, not while typing; the field shows the saved value, in its tidy form.
      useUi.getState().showToast('Saved', { icon: 'check', ms: 2000, key: 'saved' })
      if (seq.current === mine) setSaved(null)
    }, (e: unknown) => {
      settle()
      // The take-back came in its own render while the write was on its way: it is spent.
      if (shown.current === sent.current?.from) setIgnored(null)
      if (seq.current !== mine) return
      if (e instanceof AgentError && e.reason === REASON.overCeiling) { setError(e.message); setRefusedOver(r.value); return }
      // Any other refusal was already told by the agent's own notice (or `tell`): the field shows the saved value again.
      setSaved(null)
    })
  }
  return (
    <div className="flex max-w-full flex-col items-end">
      <Input {...common} value={draft} inputMode={type === 'money' || type === 'jobBudget' ? 'decimal' : 'email'} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        onChange={e => {
          const r = over ? checkField(type, e.target.value, row.limit) : null
          setDraft(e.target.value)
          setError(r && 'error' in r && r.error === over ? over : null)
          setRefusedOver(null)
          seq.current++
          if (pending && sent.current) setIgnored(new Set([sent.current.to, sent.current.from]))
        }}
        onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } }} />
      {/* Always in the page, so a refusal that appears is read out (a live region added with its text often isn't). A real
          box (not display: contents, which some browsers don't announce from) with no height while empty: the gap is the
          message's own margin. */}
      <div aria-live="polite" className="max-w-full">
      {error && (
        <p id={errorId} className="mx-0 mt-1.5 mb-0 w-55 max-w-full text-sm text-pretty text-destructive-text">
          {error}
          {(error === over || refusedOver !== null) && <> <Button variant="link" className="h-auto p-0 align-baseline text-sm" onMouseDown={e => e.preventDefault()}
            onClick={() => useUi.getState().openTeam('change', `Please raise our plan's monthly limit. We'd like a cap of ${draft.trim()}.`)}>Ask to raise it</Button></>}
        </p>
      )}
      </div>
    </div>
  )
}
