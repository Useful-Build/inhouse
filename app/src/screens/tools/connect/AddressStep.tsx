// The address view: paste an address and Continue. While it's asked, the field stands still and one quiet line says what
// is happening and what isn't sent. Detection never follows a redirect, sends a login or runs a tool.
import type { ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Button } from '../../../ui'
import { Foot } from './ConnectDialog'

export function AddressStep({ value, onChange, onCheck, onCancel, checking, host, error, refused, children }: {
  value: string; onChange: (v: string) => void; onCheck: () => void; onCancel: () => void; checking: boolean
  /** The host being asked, for the quiet line. */
  host: string | null; error: string | null
  /** The hub turned this address away: it has to change before it's asked again. */
  refused: boolean
  /** Between the field and the buttons (why the last check was refused). */
  children?: ReactNode
}) {
  return (
    <form className="mt-5" onSubmit={e => { e.preventDefault(); if (!checking) onCheck() }}>
      <Label htmlFor="connect-address" className="mb-1.5 block text-sm">Address</Label>
      <Input id="connect-address" className="font-mono" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder="https://mcp.example.com/mcp" value={value} readOnly={checking} aria-invalid={error !== null}
        aria-describedby={error !== null ? 'connect-address-error connect-address-help' : 'connect-address-help'} onChange={e => onChange(e.target.value)} />
      {error !== null && <p id="connect-address-error" role="alert" className="mt-1.75 text-sm text-pretty text-destructive-text">{error}</p>}
      {/* One live region, there before the check and after it: only its words change. */}
      <p id="connect-address-help" role="status" aria-live="polite" className="mt-1.75 text-sm text-pretty wrap-anywhere text-muted-foreground empty:hidden">
        {checking && host !== null && `Asking ${host} what it needs. No login is sent.`}
      </p>
      {children}
      <Foot>
        <Button variant="ghost" size="lg" className="text-foreground" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="lg" disabled={checking || error !== null || refused}>{checking ? <><Spinner aria-hidden="true" />Checking</> : 'Continue'}</Button>
      </Foot>
    </form>
  )
}
