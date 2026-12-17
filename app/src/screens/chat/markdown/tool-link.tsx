// The one way a tool link is drawn: an address a connected tool returned in this chat as a link of its own, which the
// server kept in a checked answer and stamped on its text part (shared/protocol/tool-links.ts). It opens in a new tab
// that learns nothing of the app (no opener, no referrer), and the host it goes to is always in view after the label,
// outside the link: a label can say anything, the host can't. The host is drawn by CSS (`tool-link-host`), not as
// text, so a copy of the answer carries the words the agent wrote and nothing more: the stored drawn text
// (shared/typed-links-drawn.ts) and the answer link check read the same words as before.
import type { ReactNode } from 'react'
import type { ToolLinkTarget } from './policy'

const ANCHOR = 'font-medium underline underline-offset-2 hover:text-foreground-2'

/** `picture`: the link stands where a picture was written (its words link to it; nothing is loaded). */
export function ToolLink({ to, picture = false, children }: { to: ToolLinkTarget; picture?: boolean; children: ReactNode }) {
  return (
    <>
      <a href={to.href} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" data-tool-link {...(picture ? { 'data-md-picture': true } : {})} className={ANCHOR}>{children}</a>
      {to.showHost && <span data-tool-link-host={to.host} className="tool-link-host text-foreground-3" />}
    </>
  )
}
