// The about line on the Connected step: drafted through route 178 and saved through route 163 when Done confirms it.
import { agent } from '../../../agent'
import type { ConnectionDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'

/** The about line on this step: how to draft it, and how to save what Done confirms (a sentence back when it didn't save). */
export interface AboutOnConnect {
  draft: () => Promise<string>
  save: (about: string) => Promise<string | null>
}

/**
 * Drafting through route 178 and saving through route 163, at the connection's revision as it stands (`current`). A stale
 * one reads the connection again (`reread`), so Done's next try is at the revision there now; a saved one hands back
 * the connection as saved the same way.
 */
export function aboutOnConnect(current: () => ConnectionDetail, reread: (c: ConnectionDetail) => void): AboutOnConnect {
  return {
    draft: () => agent.connections.draftAbout(current().id),
    save: async about => {
      const c = current()
      try {
        // The saved connection carries its new revision, so a save after this one (the trust offer) goes at it.
        reread(await agent.connections.update(c.id, { ifRev: c.rev, about }))
        return null
      } catch (e) {
        if (!(e instanceof AgentError && e.code === 'conflict')) return "We couldn't save that. Try again."
        // If the read fails too, the sentence still stands and Done can be pressed again.
        const now = await agent.connections.read(c.id).catch(() => null)
        if (now !== null) reread(now)
        return 'Someone changed this connector meanwhile. Check it and save again.'
      }
    },
  }
}
