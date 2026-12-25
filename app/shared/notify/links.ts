// The app links a notice may carry. Pure, with no imports at all, so
// the hub's bundle can include it as well as the server. A link is never parsed out of model text: it comes from a typed
// `{ kind, id? }` and this table alone turns it into a path (Slack) or the bell's link.
// The bell link has no approval or routine id, so those go to
// their page on the bell while Slack keeps the id in its path. The app routes by the hash alone (src/App.tsx `fromHash`),
// so a path without `/#` would open whatever page was last shown.

export const LINK_KINDS = ['approval', 'chat', 'today', 'activity', 'routine'] as const
export type LinkKind = (typeof LINK_KINDS)[number]

export type NoticeLinkInput = { kind: LinkKind; id?: string }

/**
 * A routine run's link: the routine and its run's chat. Never one the agent picks (`LINK_KINDS` stays as the
 * `notification_send` tool and the hub list it): only the server's own routine notices carry it.
 */
export type RunLinkInput = { kind: 'run'; routineId: string; chatId: string }

/**
 * The bell link (`AgentNotificationSchema.shape.link`), written out here so this file imports nothing. A run's link is
 * the Routines page with the run beside it (`run`): a tab from before it reads the page link and drops `run`, so it
 * opens Routines, as every routine notice did.
 */
export type BellLink =
  | { to: 'page'; page: 'today' | 'approvals' | 'activity' | 'routines'; run?: { routineId: string; chatId: string } }
  | { to: 'chat'; id: string }

/** The app's id rule for chats, approvals and routines (a chat id, a notice link id). */
const APP_ID = /^[A-Za-z0-9_-]{1,64}$/

type Row = { needsId: boolean; path: (id: string) => string; bell: (id: string) => BellLink }

const TABLE: Readonly<Record<LinkKind, Row>> = {
  approval: { needsId: true, path: id => `/#/approvals/${id}`, bell: () => ({ to: 'page', page: 'approvals' }) },
  chat: { needsId: true, path: id => `/#/chats/${id}`, bell: id => ({ to: 'chat', id }) },
  today: { needsId: false, path: () => '/', bell: () => ({ to: 'page', page: 'today' }) },
  activity: { needsId: false, path: () => '/#/activity', bell: () => ({ to: 'page', page: 'activity' }) },
  routine: { needsId: true, path: id => `/#/routines/${id}`, bell: () => ({ to: 'page', page: 'routines' }) },
}

export const isLinkKind = (v: unknown): v is LinkKind => typeof v === 'string' && (LINK_KINDS as readonly string[]).includes(v)

/**
 * The checked link, or null when it can't be used (an unknown kind, a missing or malformed id where one is needed, an
 * id where none is). Null means the link is dropped and the caller records that.
 */
export function checkLink(link: unknown): NoticeLinkInput | null {
  if (typeof link !== 'object' || link === null) return null
  const { kind, id } = link as { kind?: unknown; id?: unknown }
  if (!isLinkKind(kind)) return null
  const row = TABLE[kind]
  if (row.needsId) return typeof id === 'string' && APP_ID.test(id) ? { kind, id } : null
  return id === undefined ? { kind } : null
}

/** The app path for a checked link (Slack composes `APP_ORIGIN + path`). Null for an unusable link. */
export function linkPath(link: unknown): string | null {
  const ok = checkLink(link)
  return ok ? TABLE[ok.kind].path(ok.id ?? '') : null
}

/** A run link's routine and chat ids, or null when either breaks the app's id rule. */
function checkRun(link: RunLinkInput): RunLinkInput | null {
  return link.kind === 'run' && APP_ID.test(link.routineId) && APP_ID.test(link.chatId) ? link : null
}

/** The app path for a run (Slack composes `APP_ORIGIN + path`); null for an unusable one. */
export function runLinkPath(link: RunLinkInput): string | null {
  const ok = checkRun(link)
  return ok ? `/#/routines/${ok.routineId}/runs/${ok.chatId}` : null
}

/** The bell's link for a run: Routines, with the run named. Throws on ids the app never makes (a server bug). */
export function runBellLink(link: RunLinkInput): BellLink {
  const ok = checkRun(link)
  if (!ok) throw new Error('notify links: a run link with an id the app never makes')
  return { to: 'page', page: 'routines', run: { routineId: ok.routineId, chatId: ok.chatId } }
}

/** The bell's link for a checked link; Today when there's none or it's unusable (notices always carry a link). */
export function bellLink(link: unknown): BellLink {
  const ok = checkLink(link)
  return ok ? TABLE[ok.kind].bell(ok.id ?? '') : { to: 'page', page: 'today' }
}
