// What the model reads when the hub's read list doesn't hold the tool it called (egress/hub.ts), in our words.
import type { ToolNotListedWhy } from '../../hub/index/contract.ts'
import { ACTIONS_TOOL_PREFIX } from '../../shared/protocol/writes.ts'

const CONNECTION_ACCOUNT = /^mcp:[a-z][a-z0-9]{1,23}$/
/** A connection's account id from a listed tool's `source`, when it names one (`mcp:<slug>`). */
export const connectionOf = (t: { source?: string | undefined }): string | undefined => (t.source !== undefined && CONNECTION_ACCOUNT.test(t.source) ? t.source : undefined)

/**
 * What the model reads when a call names a tool the hub's read list doesn't: only reading tools run here. Writes go
 * through the `actions` server and a person's OK (server/egress/actions.ts), never through `apps`.
 */
export const NOT_LISTED_TEXT = "not_listed: this tool isn't available to run right now, so it didn't run and nothing outside Inhouse was changed. Only reading tools run here, and only while their app is connected: if the person expected it to work, ask them to check its app in Plugins > Connectors (it may be paused or need a reconnect)."
/**
 * What the model reads when it calls a read of customer details on a turn that isn't a person's own message
 * (egress/customer-details.ts): the read is listed for the chat, and this turn may not use it.
 */
export const CUSTOMER_DETAILS_NOT_NOW_TEXT = "not_now: this didn't run and nothing was read. A customer's details are read only while answering a person's own message in this chat, and this turn isn't one (a job's step, or the turn after an approval or a question). Don't retry: say what you still need, and the person can ask again."
/**
 * What the model reads when the hub said why a connection's read tool isn't listed now (contract.ts `ToolNotListed`):
 * our words for each fixed reason, naming the connection by its slug only. A reason this Worker doesn't know, or no
 * reason (a hub without it, or a name it can't speak of), is NOT_LISTED_TEXT.
 */
export const NOT_LISTED_WHY_TEXT: Record<ToolNotListedWhy, (app: string, tool: string) => string> = {
  sign_in_again: app => `not_listed: this tool didn't run and nothing outside Inhouse was changed. ${app} needs someone to sign in to it again. Don't retry: tell the person, so an Admin can sign in to ${app} again in Plugins > Connectors (or they can, if it's their own connection).`,
  needs_key: app => `not_listed: this tool didn't run and nothing outside Inhouse was changed. ${app} needs its key given again. Don't retry: tell the person, so an Admin can give ${app} its key again in Plugins > Connectors (or they can, if it's their own connection).`,
  paused: app => `not_listed: this tool didn't run and nothing outside Inhouse was changed. ${app} is paused. Don't retry: tell the person, so an Admin can resume ${app} in Plugins > Connectors (or they can, if it's their own connection).`,
  tool_gone: app => `not_listed: this tool didn't run and nothing outside Inhouse was changed. ${app} no longer offers this tool: its server dropped or renamed it. Don't retry it: look for another tool that does the job, or tell the person this tool is gone from ${app}.`,
  // The agent's own tool list is from the turn's start, so the action may not be in it before the next message.
  write_now: (app, tool) => `not_listed: this tool didn't run and nothing outside Inhouse was changed. Its permission on ${app} changed, so it runs as an action now: call ${ACTIONS_TOOL_PREFIX}${tool} with the same input. If you don't have that tool yet, tell the person its permission changed and that you can use it from their next message.`,
}
/** The model's text for a tool the per-call check didn't find: the hub's reason in our words when it gave one we know. */
export function notListedText(notListed: { why: string; source: string } | undefined, tool: string): string {
  const words = notListed !== undefined && Object.hasOwn(NOT_LISTED_WHY_TEXT, notListed.why) ? NOT_LISTED_WHY_TEXT[notListed.why as ToolNotListedWhy] : undefined
  const id = notListed !== undefined ? connectionOf(notListed) : undefined
  return words !== undefined && id !== undefined ? words(`"${id.slice(4)}"`, tool) : NOT_LISTED_TEXT
}
