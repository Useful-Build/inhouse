// An Admin's "Always allow this tool" on a connected tool's card (`levelTool`): it approves this use and sets the tool to
// Always allow (route 169), a level on the tool as its page sets it, never a grant. The tool is read first and must still be
// at the definition the card was made for: one that changed or left the list changes nothing, and the card says so.
// Approve goes before the level, so a refused answer leaves the tool as it was; a level the hub then refuses leaves this use
// approved and says the tool still needs approval.
import { agent } from '../../agent'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { modeFor } from '../tools/page/levels'

export const TOOL_CHANGED = "This tool changed since the card was made, so nothing was set. Approve this use, or set the tool on its page."

/** The answer's words: the level set, or this use approved with the tool left at Needs approval. */
export const levelSetToast = (name: string): string => `Approved. ${name} is always allowed now, so your Inhouse agent won't ask next time.`
export const levelNotSetText = (name: string): string => `This use is approved, but ${name} still needs approval. Set it on the tool's page.`

/** Approves `card` and sets its tool to Always allow; `levelSet` false when the approval went through and the level didn't. */
export async function allowToolAlways(card: ActionCard): Promise<{ card: ActionCard; levelSet: boolean }> {
  const want = card.levelTool
  if (!want) throw new Error('allowToolAlways: the card names no tool to set')
  const id = card.tool.accountId
  const snap = await agent.connections.tools(id)
  const tool = snap.tools.find(t => t.name === want.name)
  if (!tool || tool.defHash !== want.defHash || tool.hidden !== null) throw new AgentError('unavailable', TOOL_CHANGED)
  const answered = await agent.answerAction(card.id, card.rev, 'approve')
  try {
    await agent.connections.confirmTools(id, { generation: snap.generation, ifRev: snap.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode: modeFor(tool, 'allow') }] })
    return { card: answered, levelSet: true }
  } catch (e) {
    console.warn('Inhouse: the card was approved, but the tool\'s level was not set.', e)
    return { card: answered, levelSet: false }
  }
}
