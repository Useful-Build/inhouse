// Step 1: paste an address. While it's asked, the field stands still and one quiet line says what
// is happening and what isn't sent. Detection never follows a redirect, sends a login or runs a tool.
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Button, Segmented } from '../../../ui'
import { LIBRARY_NOTE } from '../page/view'

import type { WhoUses } from './flow'

/** Everyone (the default) or Only me, with what each means. Only me also says where its files go. */
export function WhoUsesIt({ value, onChange }: { value: WhoUses; onChange: (v: WhoUses) => void }) {
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-sm font-strong">Who uses it</p>
      <Segmented label="Who uses it" value={value} options={[['everyone', 'Everyone'], ['me', 'Only me']]} onChange={onChange} />
      <p className="mt-2 text-sm text-pretty text-muted-foreground">
        {value === 'me'
          ? "Only your chats and the routines you wrote use it. Other admins can't see or use it. A tool from Popular tools is always for everyone."
          : 'Every chat and routine on the team can use it.'}
      </p>
      {value === 'me' && <p className="mt-1.5 text-sm text-pretty text-foreground">{LIBRARY_NOTE}</p>}
    </div>
  )
}

export function AddressStep({ value, onChange, onCheck, checking, host, error }: {
  value: string; onChange: (v: string) => void; onCheck: () => void; checking: boolean
  /** The host being asked, for the quiet line. */
  host: string | null; error: string | null
}) {
  return (
    <form className="mt-2" onSubmit={e => { e.preventDefault(); if (!checking) onCheck() }}>
      {/* The step's own title says Address: the label stays for screen readers and is shown to no one. */}
      <Label htmlFor="connect-address" className="sr-only">Address</Label>
      <div className="flex flex-wrap gap-2.5">
        <Input id="connect-address" className="min-w-0 flex-1 basis-60 font-mono text-sm" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false}
          placeholder="https://mcp.example.com/mcp" value={value} readOnly={checking} aria-invalid={error !== null}
          aria-describedby={error !== null ? 'connect-address-error connect-address-help' : 'connect-address-help'} onChange={e => onChange(e.target.value)} />
        <Button type="submit" size="lg" disabled={checking || value.trim() === ''} className="min-w-35">
          {checking ? <><Spinner aria-hidden="true" />Checking</> : 'Check address'}
        </Button>
      </div>
      {error !== null && <p id="connect-address-error" role="alert" className="mt-2 text-sm text-pretty text-destructive-text">{error}</p>}
      {/* One live region, there before the check and after it: only its words change. */}
      <p id="connect-address-help" role="status" aria-live="polite" className="mt-2.5 text-sm text-pretty text-muted-foreground">
        {checking && host !== null ? `Asking ${host} what it needs. No login is sent.` : 'We only ask the server what it needs. No login is sent and no tool is run.'}
      </p>
      {!checking && <p className="mt-2 text-sm text-pretty text-muted-foreground">Only have the tool's website? Paste that. We'll tell you if it needs a built connector.</p>}
    </form>
  )
}
