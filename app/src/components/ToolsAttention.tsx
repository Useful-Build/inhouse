// The tools menu's NEEDS ATTENTION section, under the tools read now (tools-attention.ts says which and why). An Admin's
// row is the fix: Resume puts the tool back here at once, Reconnect starts the tool's own sign-in (as its page does).
// A Member's row is greyed text with who can fix it, and no button the server would refuse them.
import { useId, useState } from 'react'
import type { ToolDetail } from '../agent/types'
import { agent } from '../agent'
import { cn } from '@/lib/utils'
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useUi } from '../state/store'
import { ToolTile } from './ToolTile'
import { FIX_WORDS, askOf, type AttentionTool } from './tools-attention'

/** A row's tile, greyed since the tool isn't read: its colour goes, never its contrast. */
const GREY = 'grayscale'

export function ToolsAttention({ rows, admin, detail, admins = [] }: { rows: readonly AttentionTool[]; admin: boolean; detail: (key: string) => ToolDetail; admins?: readonly string[] }) {
  const head = useId()
  const go = useUi(s => s.go)
  const showToast = useUi(s => s.showToast)
  // The tool being resumed: its row says so, and a second press waits for the first.
  const [resuming, setResuming] = useState<string | null>(null)
  if (rows.length === 0) return null

  const reconnect = async (t: AttentionTool) => {
    const d = detail(t.key)
    if (d.connection === undefined) {
      const { connectTool } = await import('../screens/tools/reconnect')
      await connectTool(t.key, 'Reconnect', (text, tier) => showToast(text, { icon: 'info', tier }))
      return
    }
    // A key has no sign-in to start (the hub refuses one): the connect dialog opens at the step that takes a new key.
    if (d.connection.path === 'key') { go('connect', { connectKey: t.key.slice('mcp:'.length) }); return }
    const { reconnectConnection } = await import('../screens/tools/reconnect')
    const r = await reconnectConnection(d.connection)
    if (r.kind === 'needs-app') {
      const { rememberNeedsApp } = await import('../screens/tools/connect/pending')
      rememberNeedsApp(r.slug)
      go('connect', { connectKey: r.slug })
    } else if (r.kind === 'ask-host') go('connect', { connectKey: r.slug })
    else if (r.kind === 'refused' || r.kind === 'failed') showToast("We couldn't start the sign-in. Try again.", { icon: 'info', tier: 'error' })
  }

  const fix = (t: AttentionTool) => {
    if (t.fix === 'reconnect') { void reconnect(t); return }
    if (resuming !== null) return
    setResuming(t.key)
    // A refused save has told the person already (every code has its notice); this only keeps it from going unhandled.
    agent.setToolPaused(t.key, false).then(() => showToast(`Your Inhouse agent can read ${t.name} again.`), () => {}).finally(() => setResuming(null))
  }

  const words = (t: AttentionTool) => (
    <span className="min-w-0 flex-1">
      <span className="block text-base font-medium text-foreground-3">{t.name}</span>
      <span className="block text-xs text-warning-text">{resuming === t.key ? 'Resuming' : t.why}</span>
      {!admin && askOf(t.fix, admins) !== null && <span className="mt-0.5 block text-xs text-muted-foreground">{askOf(t.fix, admins)}</span>}
    </span>
  )

  return (
    <>
      <DropdownMenuSeparator className="mx-1.5 my-1" />
      <DropdownMenuLabel id={head} className="px-2.5 pt-2 pb-1 text-caps font-semibold tracking-label-wide text-muted-foreground">NEEDS ATTENTION</DropdownMenuLabel>
      <DropdownMenuGroup aria-labelledby={head} data-tools-attention>
        {rows.map(t => {
          const tile = <ToolTile k={t.key} detail={detail(t.key)} className={cn('mt-0.5 self-start', GREY)} />
          return admin && t.fix !== null
            ? (
              // The whole row is the fix, so its name says the tool, why and what pressing it does.
              <DropdownMenuItem key={t.key} data-attention-row={t.key} className="items-start py-2 pl-2.5"
                onSelect={e => { if (t.fix === 'resume') e.preventDefault(); fix(t) }}>
                {tile}
                {words(t)}
                <span className="flex-none self-center text-sm font-semibold text-brand-text">{FIX_WORDS[t.fix]}</span>
              </DropdownMenuItem>
            )
            : (
              <div key={t.key} data-attention-row={t.key} className="flex items-start gap-3 rounded-lg px-2.5 py-2">
                {tile}
                {words(t)}
              </div>
            )
        })}
      </DropdownMenuGroup>
    </>
  )
}
