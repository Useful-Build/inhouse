// An Admin replaces the app a sign-in uses (route 166's `client`): the one question, with the new app's ID and secret
// under it. A login held under the old app ends there (the hub moves the tool to Sign in again), and its tools and
// permissions stay. The secret is write-only: it empties as it's sent, and nothing shows it back.
import { useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button, Window } from '../../../ui'
import { credentialProblem } from '../connect/flow'
import { SecretField } from '../connect/FoundStep'
import { BusyLabel } from './BusyLabel'

export function ReplaceApp({ name, signedIn, onCancel, onSave }: {
  name: string
  /** It holds a login now, which the new app ends. */
  signedIn: boolean
  onCancel: () => void
  /** Saves the app; resolves with a sentence to show when it wasn't saved, else null (the window closes). */
  onSave: (clientId: string, clientSecret: string | null) => Promise<string | null>
}) {
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const idBad = credentialProblem(id.trim(), 512)
  const secretBad = credentialProblem(secret, 4096)
  const held = busy || id.trim() === '' || idBad !== null || secretBad !== null
  // The window leaves Escape to the screens (as Confirm does): it cancels, unless the app is on its way.
  const cancel = useRef(() => { if (!busy) onCancel() })
  useEffect(() => { cancel.current = () => { if (!busy) onCancel() } })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <Window onClose={() => cancel.current()} label={`Replace ${name}'s app`} size="sm" layer="confirm" initialFocus="#replace-client-id">
      <form data-replace-app className="px-5.5 pt-5.5 pb-5" onSubmit={e => {
        e.preventDefault()
        if (held) return
        const sent = secret
        setSecret(''); setBusy(true); setFailed(null)
        void onSave(id.trim(), sent === '' ? null : sent).then(why => { if (why !== null) { setBusy(false); setFailed(why) } })
      }}>
        <h2 className="text-xl font-semibold tracking-stat">Replace {name}'s app?</h2>
        <p className="mt-2 mb-0 text-base leading-prose text-pretty text-foreground-3">
          {signedIn
            ? `${name} moves to Sign in again until someone signs in with the new app. Its tools and permissions stay as they are.`
            : `The next sign-in to ${name} uses the new app.`}
        </p>
        <div className="mt-4">
          <Label htmlFor="replace-client-id" className="mb-1.5 block text-sm font-strong">Client ID</Label>
          <Input id="replace-client-id" className="font-mono text-sm" autoComplete="off" autoCapitalize="none" spellCheck={false} data-write-only value={id}
            aria-invalid={idBad ? true : undefined} aria-describedby={idBad ? 'replace-client-id-problem' : undefined} onChange={e => setId(e.target.value)} />
          {idBad && <p id="replace-client-id-problem" role="alert" className="mt-1.5 text-sm text-destructive-text">{idBad}</p>}
        </div>
        <SecretField id="replace-client-secret" label="Client secret" value={secret} onChange={setSecret} problem={secretBad} hint="Pasted once. No one can view it after that." />
        {failed !== null && <p role="alert" className="mt-3 text-sm text-pretty text-destructive-text">{failed}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" size="lg" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="destructive" size="lg" disabled={held}><BusyLabel busy={busy} idle="Replace app" doing="Replacing" /></Button>
        </div>
      </form>
    </Window>
  )
}
