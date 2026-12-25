// Scripted scenarios for asks in the agent's flow, for a container run on the sandbox deploy with an
// operation turned on through the test-fakes hook. `action-tag-add`: turn 0 calls the `actions` server's
// `shopify_order_tag_add` (the write tool, waited on by the egress); turn 1 answers once that call's result is back, and
// it must be the egress's own answer (its words, or the structured JSON the real CLI passes on) with the action's id
// (never connector output). `action-approval-request`: the same through `approval_request` on the `inhouse` server (a
// card only, never a wait). The person answers the card through the real route while the first call waits; either way
// the result reaches the chat through the tool call or a resume.
import type { MessagesRequest, Scenario } from '../index.ts'
import { isMainLoop, resultBlock, resultText } from './leak-check.ts'

export const ACTION_ORDER_ID = 'gid://shopify/Order/9001'
export const ACTION_TAG = 'm2d-scripted'
export const ACTION_TOOL = 'mcp__actions__shopify_order_tag_add'
export const APPROVAL_REQUEST_TOOL = 'mcp__inhouse__approval_request'
/** Turn 0's words before the write call: the turn's stored answer holds them, then `ACTION_DONE`. */
export const ACTION_STARTED = 'Adding the tag.'
export const ACTION_DONE = 'The tag action has its answer.'
export const APPROVAL_ASKED = 'The approval is in Approvals.'

const ACTION_ID = /^ac_[A-Za-z0-9_-]{22}$/

/**
 * The action's id as the result names it. The real CLI (2.1.328) hands the model a tool's `structuredContent` as JSON
 * (`{"approval_id":"ac_…","status":"sent"}`) in place of its text when the tool gives both, as the egress and the
 * `inhouse` server do; a client that passes the text on shows the words' `(approval_id: ac_…)`. Either way, the id.
 */
const actionIdIn = (text: string): string | undefined => {
  try {
    const data: unknown = JSON.parse(text)
    const id = typeof data === 'object' && data !== null ? (data as { approval_id?: unknown }).approval_id : undefined
    if (typeof id === 'string') return ACTION_ID.test(id) ? id : undefined
  } catch {
    // Not JSON: the words, below.
  }
  return /\(approval_id: (ac_[A-Za-z0-9_-]{22})\)/.exec(text)?.[1]
}

/** The call's result is back, not an error, and names the action by its id (the egress's and the tool's own answer). */
const answeredWithAction = (id: string) => (r: MessagesRequest): true | string => {
  const m = isMainLoop(r)
  if (m !== true) return m
  const b = resultBlock(r, id)
  if (!b) return `no result for ${id}`
  const text = resultText(b)
  if (b.is_error === true) return `result for ${id} is an error: "${text.slice(0, 300)}"`
  if (actionIdIn(text) === undefined) return `result for ${id} names no action: "${text.slice(0, 300)}"`
  return true
}

const args = { orderIds: [ACTION_ORDER_ID], tags: [ACTION_TAG] }

export const ACTIONS_SCENARIOS: Record<string, Scenario> = {
  'action-tag-add': {
    turns: [
      { content: [{ type: 'text', text: ACTION_STARTED }, { type: 'tool_use', id: 'toolu_scripted_action_tag', name: ACTION_TOOL, input: args }], expect: isMainLoop },
      { content: [{ type: 'text', text: ACTION_DONE }], expect: answeredWithAction('toolu_scripted_action_tag') },
    ],
  },
  'action-approval-request': {
    turns: [
      {
        content: [{ type: 'tool_use', id: 'toolu_scripted_action_ask', name: APPROVAL_REQUEST_TOOL, input: { operation: 'shopify_order_tag_add', args } }],
        expect: isMainLoop,
      },
      { content: [{ type: 'text', text: APPROVAL_ASKED }], expect: answeredWithAction('toolu_scripted_action_ask') },
    ],
  },
}
