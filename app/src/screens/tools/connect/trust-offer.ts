// Connected's trust offer for a tool made to receive store data (catalog `receivesStoreData`): ticked until the Admin
// unticks it, and saved (route 164, at the revision the confirm left) only when they leave the step by one of its
// buttons, so it's always their own click and never silently on. Closing the dialog leaves the tool untrusted.
import { useEffect, useRef, useState } from 'react'
import { agent } from '../../../agent'
import type { ConnectionDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { useUi } from '../../../state/store'
import type { TrustOffer } from './ConnectedStep'

const CLEAR = { saving: false, error: null as string | null, landed: false }

/** `readAgain`: the connection as it is now, read after a refused save, so the next try is at its revision. */
export function useTrustOffer(readAgain: (now: ConnectionDetail) => void) {
  const [on, setOn] = useState(true)
  const [save, setSave] = useState(CLEAR)
  const alive = useRef(true)
  // Set in the click itself, so a second click in the same tick (before `saving` disables the buttons) sends nothing.
  const leaving = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  /** A new connection, or the flow from the start: ticked again, with nothing said. */
  const reset = () => { setOn(true); setSave(CLEAR) }

  /**
   * What Connected shows, or null where nothing is offered. A save that landed though it seemed to fail stays shown as
   * trusted, even though the tool, trusted now, is no longer offered.
   */
  const view = (offered: boolean): TrustOffer | null =>
    (offered || save.landed ? { on, onChange: v => { setOn(v); setSave(CLEAR) }, ...save } : null)

  /**
   * Leaving Connected: a ticked offer is saved first, and the way on waits for it. A refusal stays on the step, said under
   * the box, so the Admin can try again or untick it.
   */
  async function leave(c: ConnectionDetail | null, offered: boolean, then: () => void): Promise<void> {
    if (c === null || !offered || !on) { then(); return }
    if (leaving.current) return
    leaving.current = true
    setSave({ saving: true, error: null, landed: false })
    try {
      await agent.connections.setTrusted(c.id, { trusted: true, ifRev: c.rev })
      void agent.retry('tools')
      if (!alive.current) return
      useUi.getState().showToast(`${c.name} can get your other tools' data.`)
      setSave(CLEAR)
      then()
    } catch (e) {
      // A timeout or a dropped answer can hide a save that landed, and a conflict can be someone else trusting it: read
      // it again before saying anything, so the step never says untrusted about a tool that is trusted.
      const conflict = e instanceof AgentError && e.code === 'conflict'
      const now = await agent.connections.read(c.id).catch((err: unknown) => { console.warn('Inhouse: could not read the connection again.', err); return null })
      if (!alive.current) return
      if (now !== null) readAgain(now)
      if (now?.trusted === true) {
        void agent.retry('tools')
        setSave({ saving: false, error: null, landed: true })
        return
      }
      setSave({ saving: false, landed: false, error: conflict ? 'Someone changed this connector meanwhile. Try again.' : `Sharing with ${c.name} didn't save. Try again, or untick it.` })
    } finally {
      leaving.current = false
    }
  }

  return { view, leave, reset }
}
