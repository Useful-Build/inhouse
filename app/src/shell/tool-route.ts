// Whether a link to a tool names one. The sign-in's return opens `/tools/<tool>` before the tools have been read, so a
// key the list doesn't hold yet isn't unknown until the read has answered: until then the page waits.
import type { ToolsData } from '../agent/types'

/** Slack's own page (`#/tools/slack`): there whether or not a Slack connection is, since everyone links their account on it. */
export const SLACK_KEY = 'slack'

const listedName = (t: ToolsData, k: string): string | undefined => t.channels.find(c => c.key === k)?.name ?? (Object.hasOwn(t.details, k) ? t.details[k].name : undefined)

/** A tool's or channel's name, or undefined for a key that is neither (a stale or typed link). */
export const toolName = (t: ToolsData, k: string): string | undefined => listedName(t, k) ?? (k === SLACK_KEY ? 'Slack' : undefined)

export type ToolRoute = 'known' | 'wait' | 'unknown' | 'failed'
/** A tool connected by address (`mcp:<slug>`, the hub's `CONNECTION_ACCOUNT_ID`): route C lists these apart from the built-in tools. */
const isConnection = (k: string): boolean => /^mcp:[a-z][a-z0-9]{1,23}$/.test(k)

/**
 * `status` is the tools resource's: `loading` until the first read answers. A read that failed says nothing about the key, so
 * the link stays and the page shows the failure (`failed`); only a read that worked can call a key `unknown`. The same holds for
 * a tool connected by address when route C couldn't read those (`connectionsUnreadable`): the list holds only the built-in
 * tools then, so the key's absence says nothing.
 */
export const toolRoute = (t: ToolsData, k: string, status: 'loading' | 'ready' | 'error'): ToolRoute =>
  listedName(t, k) !== undefined ? 'known'
    : status === 'loading' ? 'wait'
      : status === 'error' || (t.connectionsUnreadable === true && isConnection(k)) ? 'failed'
        : k === SLACK_KEY ? 'known' : 'unknown'
