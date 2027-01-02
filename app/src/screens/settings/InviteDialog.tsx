// Invite someone: name, work email, job title and role. Saved through `inviteMember`, which only adds them to the team: no
// email goes out and the brand's sign-in isn't changed, so the window says both. A refusal shows here and keeps what was typed.
import { useEffect, useRef, useState } from 'react'
import { MEMBER_TEXT_MAX } from '../../../shared/member-text'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import type { MemberRole } from '../../agent/types'
import { useUi } from '../../state/store'
import { Button, Window, WindowHeader } from '../../ui'
import { useEscape } from '../../ui/fields'
import { RadioGroup, RadioOption } from '../../ui/radio'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { checkField } from './content'

/** What a refused invite says. The agent's own words otherwise (offline, signed out), as they say what to do. */
const refusal = (e: unknown): string =>
  !(e instanceof AgentError) ? "Something went wrong. Try again."
    : e.code === 'conflict' ? 'That email is already on the team.'
      : e.code === 'forbidden' ? "You can't invite people."
        : e.message

const ROLES: [MemberRole, string, string][] = [['member', 'Member', 'Works with Inhouse'], ['admin', 'Admin', 'Changes workspace settings too']]

export function InviteDialog({ onClose, closeFocus }: {
  onClose: () => void
  /** On close, focus this instead of what opened the window. */
  closeFocus?: () => HTMLElement | null
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [title, setTitle] = useState('')
  const [role, setRole] = useState<MemberRole>('member')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { showToast } = useUi.getState()
  // It can be closed while an invite is on its way: what comes back then has no window to show in, or to close.
  const open = useRef(false)
  useEffect(() => { open.current = true; return () => { open.current = false } }, [])
  useEscape(onClose)

  const send = async () => {
    const who = name.trim()
    const mail = checkField('email', email)
    if (!who) return setError('Enter their name.')
    if ('error' in mail) return setError(mail.error)
    setError(null); setBusy(true)
    try {
      await agent.inviteMember({ name: who, email: mail.value, ...(title.trim() ? { title: title.trim() } : {}), role }, { quiet: true })
      showToast(`Invited ${who}. Inhouse didn't email them, so send them the link.`)
      if (open.current) onClose()
    } catch (e) {
      if (!(e instanceof AgentError)) console.error('Inhouse: could not invite.', e)
      if (open.current) setError(refusal(e))
      else showToast(`${who} wasn't invited. ${refusal(e)}`, { icon: 'error' })
    } finally { setBusy(false) }
  }

  const field = (id: string, label: string, value: string, set: (v: string) => void, extra?: { type?: string; hint?: string; maxLength?: number }) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-sm font-strong text-foreground-2">{label}{extra?.hint && <span className="ml-1.5 font-normal text-muted-foreground">{extra.hint}</span>}</Label>
      <Input id={id} type={extra?.type ?? 'text'} value={value} autoComplete="off" spellCheck={false} maxLength={extra?.maxLength} onChange={e => { set(e.target.value); setError(null) }}
        className="box-border h-9.5 rounded-lg bg-card px-3.25 text-base shadow-none md:text-base" />
    </div>
  )
  return (
    <Window onClose={onClose} label="Invite someone" size="sm" initialFocus="input" closeFocus={closeFocus}>
      <WindowHeader title="Invite someone" description="Inhouse doesn't email them, so send them the link yourself. Your team's sign-in (Cloudflare Access) must also allow their work email, or they can't get in." onClose={onClose} />
      <form className="flex flex-col gap-3.5 px-5.5 pt-3 pb-5.5" onSubmit={e => { e.preventDefault(); void send() }}>
        {field('invite-name', 'Name', name, setName, { maxLength: MEMBER_TEXT_MAX })}
        {field('invite-email', 'Work email', email, setEmail, { type: 'email' })}
        {field('invite-title', 'Job title', title, setTitle, { hint: 'Optional', maxLength: MEMBER_TEXT_MAX })}
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-strong text-foreground-2">Role</span>
          <RadioGroup value={role} onValueChange={v => setRole(v as MemberRole)} aria-label="Role" className="gap-0 overflow-hidden rounded-2xl border border-border bg-card">
            {ROLES.map(([value, name, text]) => <RadioOption key={value} value={value} title={name} text={text} className="border-t border-divider px-4 py-2.75 first:border-t-0" />)}
          </RadioGroup>
        </div>
        {error && <p role="alert" className="m-0 text-sm text-destructive-text">{error}</p>}
        <div className="mt-1 flex justify-end gap-2">
          <Button variant="outline" size="lg" onClick={onClose}>Cancel</Button>
          <Button size="lg" type="submit" disabled={busy}>Invite to team</Button>
        </div>
      </form>
    </Window>
  )
}
