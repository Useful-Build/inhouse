// The Admin's step (Stage 1 M4-U2a; mockup set 2, screens 1A and 2 in 1A's layout): a card on the tool's own page, where the Inhouse team's
// prepared tool waits for one sign-in or one API key. It also carries "Sign in again" and "Add a new key" when a working tool lost its
// login: the same card, the same two actions. The login page's host is named before the person leaves (N40); a key is a write-only
// field with no reveal, checked with the tool before it's saved, and nothing here ever shows it back (N42).
import { useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Button, DetailList, Icon } from '../../../ui'
import { SecretField } from '../connect/FoundStep'
import { credentialProblem } from '../connect/flow'
import { LONG_LABEL } from '../long-label'

export interface StepProps {
  name: string
  kind: 'signin' | 'key'
  /** A tool that worked and lost its login or key, not a first step: the page's one notice says what stopped, and this card carries its action. */
  again: { title: string; text: string } | null
  /** The login page's host (sign-in), known once the connection has been read; the button names it before anyone leaves. */
  loginHost: string | null
  /** The tool's own address host: the only place a key is sent. */
  toolHost: string | null
  /** The connection's destinations are still being read. */
  loading: boolean
  /** Something is already in flight: each button stands still. */
  busy: boolean
  /** A refusal of the last try, in our words (never the tool's). */
  problem: { text: string; advice: string | null } | null
  onSignIn: () => void
  /** The key, sent once: the field is emptied by the card as it goes. */
  onSaveKey: (key: string) => void
}

const MONO = 'font-mono text-sm text-foreground'

export function YourStep({ name, kind, again, loginHost, toolHost, loading, busy, problem, onSignIn, onSaveKey }: StepProps) {
  const id = useId()
  const [key, setKey] = useState('')
  // A key that was never saved opens its field at once; a replacement waits for "Add a new key".
  const [open, setOpen] = useState(again === null)
  const keyBad = credentialProblem(key, 4096)
  useEffect(() => { if (again !== null && open) document.getElementById('your-step-key')?.focus() }, [again, open])

  const title = again !== null ? again.title : kind === 'signin' ? 'Sign in to finish connecting' : `Add ${name}'s API key`
  const text = again !== null ? again.text
    : kind === 'signin'
      ? `Your Inhouse team set this up. It needs one sign-in from someone with a ${name} account, and the password stays with ${name}.`
      : `Your Inhouse team set this up. Paste a key from ${name}. We check it with ${name} before saving, and no one can view it after that.`
  const rows: [string, ReactNode][] = kind === 'signin'
    ? [["You'll sign in at", <span key="h" className={MONO}>{loginHost ?? 'Reading the address'}</span>]]
    : [['Only sent to', <span key="h" className={MONO}>{toolHost ?? 'Reading the address'}</span>]]
  const signInLabel = again !== null ? 'Sign in again' : loginHost !== null ? `Sign in at ${loginHost}` : 'Sign in'

  return (
    <section data-your-step={kind} data-again={again !== null ? '' : undefined} aria-labelledby={id} className="mt-6 rounded-2xl border border-border bg-card px-5.5 py-5">
      <div className="flex items-start gap-3.5">
        <span className={cn('flex size-8.5 flex-none items-center justify-center rounded-lg', again !== null ? 'bg-warning-tint text-warning-text' : 'bg-brand-tint text-brand')}>
          <Icon name={kind === 'signin' ? (again !== null ? 'link_off' : 'link') : (again !== null ? 'shield_lock' : 'lock')} size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={id} className="text-md font-strong text-pretty">{title}</h2>
          <p className="mt-0.5 text-sm text-pretty text-foreground-2">{text}</p>
        </div>
      </div>

      {kind === 'signin' && (
        <>
          <DetailList variant="relaxed" items={rows} className="mt-3.5 text-sm" />
          {problem && <Problem {...problem} />}
          <div className="mt-3.5"><Button size="lg" className={LONG_LABEL} disabled={busy || loading} onClick={onSignIn}>{signInLabel}</Button></div>
        </>
      )}

      {kind === 'key' && !open && (
        <>
          <DetailList variant="relaxed" items={rows} className="mt-3.5 text-sm" />
          <div className="mt-3.5"><Button size="lg" className={LONG_LABEL} onClick={() => setOpen(true)}>Add a new key</Button></div>
        </>
      )}

      {kind === 'key' && open && (
        // The field empties as it's sent, win or lose: a refused key is pasted again, and none stays on the page.
        <form onSubmit={e => { e.preventDefault(); if (!busy && !loading && key !== '' && keyBad === null) { const sent = key; setKey(''); onSaveKey(sent) } }}>
          <SecretField id="your-step-key" label="API key" value={key} onChange={setKey} problem={keyBad} />
          <DetailList variant="relaxed" items={rows} className="mt-2 text-sm" />
          {problem && <Problem {...problem} />}
          <div className="mt-3.5"><Button type="submit" size="lg" className={LONG_LABEL} disabled={busy || loading || key === '' || keyBad !== null}>Check and save key</Button></div>
        </form>
      )}

    </section>
  )
}

/** One plain line, why nothing was saved or started, and what to try. */
function Problem({ text, advice }: { text: string; advice: string | null }) {
  return (
    <p role="alert" data-your-step-problem className="mt-3 text-sm text-pretty text-destructive-text">
      {text}{advice !== null && <> {advice}</>}
    </p>
  )
}
