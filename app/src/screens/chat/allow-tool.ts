// An Admin's "Always allow this tool" on a connected tool's card (`levelTool`): it approves this use, and once that use has
// left its hold it sets the tool to Always allow (route 169), a level on the tool as its page sets it, never a grant.
// The order matters: the approved call is sent at the policy revision pinned when the card was made, and any route 169
// confirm moves that revision, so a level set during the hold would make the hub refuse the very use just approved
// (its definition no longer matches). So the card approves first and sets the level only when the card has settled (sent, failed,
// checked, or taken back). Should the page close before then, the tool stays on Needs approval: the safe side, and the
// approval's toast says to keep the page open.
// Both steps read the tool first: it must still be listed, not hidden, and still on Needs approval (`ask`), so a tool
// another Admin set meanwhile is never overridden. A server's update of its text since the card doesn't stop either step:
// the approval follows the tool, not its text (decision 0033 as amended on 2026-12-10), and the level is set at the
// definition the hub holds now.
import { agent } from '../../agent'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { modeFor } from '../tools/page/levels'

export type LevelTool = NonNullable<ActionCard['levelTool']>

export const TOOL_CHANGED = "This tool changed, or an admin set it, since the card was made, so nothing was done. Approve this use, or set the tool on its page."

/** The card states after which the use has left its hold (gone out, failed, checked, or taken back) or never will. */
const SETTLED: ReadonlySet<ActionCard['state']> = new Set<ActionCard['state']>(['sent', 'failed', NEEDS_CHECK, 'undone', 'denied', 'withdrawn', 'expired'])
export const settledForLevel = (state: ActionCard['state']): boolean => SETTLED.has(state)

export const levelPendingToast = (name: string): string => `Approved. Once it has gone out, ${name} is set to Always allow. Keep this page open until then.`
/** After the level was set; `undone`: the use was taken back in its hold, and the level still goes on. */
export const levelSetToast = (name: string, undone: boolean): string =>
  `${undone ? 'Taken back. Nothing went out. ' : ''}${name} is always allowed now, so your Inhouse agent won't ask next time.`
export const levelChangedText = (name: string): string => `${name} wasn't set to Always allow: it changed, or an admin set it, since the card was made. Its page shows how it's set.`
export const levelFailedText = (name: string): string => `${name} still needs approval: it couldn't be set to Always allow. Set it on the tool's page.`

/** The tool as the hub holds it now, when it is still listed, still on Needs approval and not one that spends (it always asks); else null. */
async function askingTool(accountId: string, want: LevelTool) {
  // As stored and without input schemas: a confirm names the tool by the hash read here, and the hub refuses a stale one.
  const snap = await agent.connections.tools(accountId, { stored: true, brief: true })
  const tool = snap.tools.find(t => t.name === want.name)
  return tool && tool.hidden === null && tool.mode === 'ask' && tool.spends !== true ? { snap, tool } : null
}

/** Approves `card` once its tool is checked; a tool that changed or was set meanwhile approves nothing. */
export async function approveForLevel(card: ActionCard): Promise<ActionCard> {
  const want = card.levelTool
  if (!want) throw new Error('approveForLevel: the card names no tool to set')
  if ((await askingTool(card.tool.accountId, want)) === null) throw new AgentError('unavailable', TOOL_CHANGED)
  return agent.answerAction(card.id, card.rev, 'approve')
}

/** Sets the tool to Always allow after its use settled: `changed` when it is no longer the card's tool on Needs approval. */
export async function setLevelAfter(accountId: string, want: LevelTool): Promise<'set' | 'changed'> {
  const now = await askingTool(accountId, want)
  if (now === null) return 'changed'
  const { snap, tool } = now
  await agent.connections.confirmTools(accountId, { generation: snap.generation, ifRev: snap.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode: modeFor(tool, 'allow') }] })
  return 'set'
}
