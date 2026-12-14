// Connected's trust offer for a tool made to receive store data (catalog `receivesStoreData`): ticked until the Admin
// unticks it, and saved (route 164, at the revision the confirm left) only when they leave the step by one of its
// buttons, so it's always their own click and never silently on. Closing the dialog leaves the tool untrusted.
import { useEffect, useRef, useState } from 'react'
import { agent } from '../../../agent'
import type { ConnectionDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { useUi } from '../../../state/store'
import type { TrustOffer } from './ConnectedStep'

const CLEAR = { saving: false, error: null as string | null }

/** `readAgain`: the connection as it is now, read after a conflict, so the next try is at its revision. */
export function useTrustOffer(readAgain: (now: ConnectionDetail) => void) {
  const [on, setOn] = useState(true)
  const [save, setSave] = useState(CLEAR)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  /** A new connection, or the flow from the start: ticked again, with nothing said. */
  const reset = () => { setOn(true); setSave(CLEAR) }

  /** What Connected shows, or null where nothing is offered. */
  const view = (offered: boolean): TrustOffer | null => (offered ? { on, onChange: v => { setOn(v); setSave(CLEAR) }, ...save } : null)

  /**
   * Leaving Connected: a ticked offer is saved first, and the way on waits for it. A refusal stays on the step, said under
   * the box, so the Admin can try again or untick it.
   */
  async function leave(c: ConnectionDetail | null, offered: boolean, then: () => void): Promise<void> {
    if (c === null || !offered || !on) { then(); return }
    setSave({ saving: true, error: null })
    try {
      await agent.connections.setTrusted(c.id, { trusted: true, ifRev: c.rev })
      void agent.retry('tools')
      if (!alive.current) return
      useUi.getState().showToast(`${c.name} is trusted with your other tools' data.`)
      setSave(CLEAR)
      then()
    } catch (e) {
      if (!alive.current) return
      const conflict = e instanceof AgentError && e.code === 'conflict'
      setSave({ saving: false, error: conflict ? 'Someone changed this tool meanwhile. Try again.' : `Trusting ${c.name} didn't save. Try again, or untick it.` })
      if (conflict) {
        agent.connections.read(c.id).then(
          now => { if (alive.current) readAgain(now) },
          (err: unknown) => console.warn('Inhouse: could not read the connection again.', err),
        )
      }
    }
  }

  return { view, leave, reset }
}
