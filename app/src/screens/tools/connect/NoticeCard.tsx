// A refusal, in place of what the step would have shown: what happened and what to do in two short
// lines, the reason's short name for the team out of the way, and Copy details. Only our own words and a fixed reason code
// show; the login server's bounded error (`Notice.said`) goes only into Copy details.
import { useState } from 'react'
import { display } from '../../../state/display'
import { fmtTime } from '../../../lib/format'
import { Button, Icon } from '../../../ui'
import { detailsText } from './words'
import type { Notice } from './words'

export function NoticeCard({ notice, host }: { notice: Notice; host: string | null }) {
  const [when] = useState(() => fmtTime(Date.now(), display()))
  const [copied, setCopied] = useState(false)
  const copy = () => {
    // The clipboard can refuse (an insecure page, a denied permission): the line then says so, never claims a copy.
    navigator.clipboard.writeText(detailsText(notice, host, `today at ${when}`)).then(() => setCopied(true), () => setCopied(false))
  }
  return (
    <div role={notice.calm ? 'status' : 'alert'} data-connect-notice={notice.calm ? 'calm' : ''} className="mt-4 rounded-xl border border-border bg-muted px-4.5 py-4">
      <div className="flex items-start gap-3.5">
        {notice.calm
          ? <span className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-fill text-foreground-2"><Icon name="info" size={18} /></span>
          : <span className="flex size-8.5 flex-none items-center justify-center rounded-lg bg-warning-tint text-warning-text"><Icon name="error" size={18} /></span>}
        <div className="min-w-0 flex-1">
          <h3 className="text-md font-strong text-pretty">{notice.title}</h3>
          <p className="mt-0.5 text-sm text-pretty text-foreground-2">{notice.text}</p>
          {notice.advice && <p className="mt-1 text-sm text-pretty text-muted-foreground">{notice.advice}</p>}
        </div>
      </div>
      <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-divider pt-2.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">{notice.reason !== null && <>Reason <span className="font-mono">{notice.reason}</span> · </>}today at {when}</span>
        <Button variant="ghost" size="sm" onClick={copy}><Icon name="content_copy" size={15} />{copied ? 'Copied' : 'Copy details'}</Button>
      </div>
    </div>
  )
}
