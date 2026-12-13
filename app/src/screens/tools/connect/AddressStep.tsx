// The address view's field: paste an address and Continue. While it's asked, the field stands still and one quiet line
// says what is happening and what isn't sent. Detection never follows a redirect, sends a login or runs a tool.
import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Button, Icon, Segmented } from '../../../ui'
import { LIBRARY_NOTE } from '../page/view'

import type { WhoUses } from './flow'

/** Whole team (the default) or Just me, with what each means. Just me also says where its files go. */
export function WhoUsesIt({ value, onChange }: { value: WhoUses; onChange: (v: WhoUses) => void }) {
  return (
    <div className="mt-5">
      <p className="mb-2 text-sm font-strong text-foreground-2">Who uses it</p>
      <Segmented label="Who uses it" value={value} options={[['everyone', 'Whole team'], ['me', 'Just me']]} onChange={onChange} className="w-full *:flex-1" />
      <p className="mt-2 text-sm text-pretty text-muted-foreground">
        {value === 'me'
          ? 'Only your tasks and routines can use it.'
          : 'Every task and routine on the team can use it.'}
      </p>
      {value === 'me' && <p className="mt-1.5 text-sm text-pretty text-foreground">{LIBRARY_NOTE}</p>}
    </div>
  )
}

export function AddressStep({ value, onChange, onCheck, checking, host, error, children }: {
  value: string; onChange: (v: string) => void; onCheck: () => void; checking: boolean
  /** The host being asked, for the quiet line. */
  host: string | null; error: string | null
  /** Between the field and Continue (Who uses it). */
  children?: ReactNode
}) {
  return (
    <form className="mt-5" onSubmit={e => { e.preventDefault(); if (!checking) onCheck() }}>
      <Label htmlFor="connect-address" className="mb-2 block text-sm font-strong text-foreground-2">Address</Label>
      <Input id="connect-address" className="font-mono text-sm" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder="https://mcp.example.com/mcp" value={value} readOnly={checking} aria-invalid={error !== null}
        aria-describedby={error !== null ? 'connect-address-error connect-address-help' : 'connect-address-help'} onChange={e => onChange(e.target.value)} />
      {error !== null && <p id="connect-address-error" role="alert" className="mt-2 text-sm text-pretty text-destructive-text">{error}</p>}
      {children}
      <Button type="submit" size="lg" disabled={checking || value.trim() === ''} className="mt-6 w-full">
        {checking ? <><Spinner aria-hidden="true" />Checking</> : <>Check the address<Icon name="arrow_forward" size={17} /></>}
      </Button>
      {/* One live region, there before the check and after it: only its words change. */}
      <p id="connect-address-help" role="status" aria-live="polite" className="mt-3 text-center text-sm text-pretty text-foreground-3">
        {checking && host !== null ? `Asking ${host} what it needs. No login is sent.` : "Only have the tool's website? Paste that, and we'll tell you what it needs."}
      </p>
    </form>
  )
}
