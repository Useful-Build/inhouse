// A refusal, in place of what the step would have shown: what happened and what to do in two short
// lines, when, and Copy details. Only our own words show; the fixed reason code (for the team) and the login server's
// bounded error (`Notice.said`) go only into Copy details.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { now } from '../../../agent'
import { display } from '../../../state/display'
import { fmtTime } from '../../../lib/format'
import { Button, Icon } from '../../../ui'
import { detailsText } from './words'
import type { Notice } from './words'

export function NoticeCard({ notice, host, flush }: { notice: Notice; host: string | null; /** No space above (the top of a pane). */ flush?: boolean }) {
  // The app's clock, not the device's: the demo's notice then reads the demo's morning, like every other shown time.
  const [when] = useState(() => fmtTime(now(), display()))
  const [copied, setCopied] = useState(false)
  const copy = () => {
    // The clipboard can refuse (an insecure page, a denied permission): the line then says so, never claims a copy.
    navigator.clipboard.writeText(detailsText(notice, host, `today at ${when}`)).then(() => setCopied(true), () => setCopied(false))
  }
  return (
    <div role="alert" data-connect-notice={notice.calm ? 'calm' : ''} className={cn('rounded-2xl bg-tile p-4', !flush && 'mt-4')}>
      <div className="flex items-start gap-3.5">
        {notice.calm
          ? <span className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-fill text-foreground-2"><Icon name="info" size={18} /></span>
          : <span className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-warning-tint text-warning-text"><Icon name="error" size={18} /></span>}
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-medium text-pretty">{notice.title}</h3>
          {/* A calm notice's own title says what its sentence does. */}
          {notice.calm !== true && <p className="mt-0.5 text-sm text-pretty text-foreground-2">{notice.text}</p>}
          {notice.advice && <p className="mt-1 text-sm text-pretty text-muted-foreground">{notice.advice}</p>}
        </div>
      </div>
      <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-divider pt-2.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">Today at {when}</span>
        <Button variant="ghost" size="sm" onClick={copy}><Icon name="content_copy" size={15} />{copied ? 'Copied' : 'Copy details'}</Button>
      </div>
    </div>
  )
}
