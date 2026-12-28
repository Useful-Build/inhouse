// What can be done to a connector, whichever kind it is, on its page and from its card's menu: pause and resume, and
// disconnect with its question. One at a time: the button that was pressed says so, and none can be pressed again until
// the answer.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../../../agent'
import { useResetOnRestore } from '../../../lib/use-reset-on-restore'
import { useUi } from '../../../state/store'
import { Button } from '../../../ui'
import { Confirm } from '../../../ui/fields'
import { BusyLabel } from './BusyLabel'

export type Working = 'pause' | 'disconnect' | 'remove' | null

export function useControls({ toolKey, name, paused }: { toolKey: string; name: string; paused: boolean }) {
  const showToast = useUi(s => s.showToast)
  const clearToast = useUi(s => s.clearToast)
  const [working, setWorking] = useState<Working>(null)
  const [confirming, setConfirming] = useState(false)
  useResetOnRestore(() => setWorking(null))
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  // Pause is in the header and Resume in the notice: once the switch flips, the pressed one is gone, so focus goes to the
  // one that took its place.
  const moved = useRef(false)
  useEffect(() => {
    if (!moved.current || working !== null) return
    moved.current = false
    if (document.activeElement === null || document.activeElement === document.body) document.querySelector<HTMLElement>('[data-pause-toggle]')?.focus()
  }, [paused, working])

  const flipPause = () => {
    setWorking('pause')
    moved.current = true
    // The toast once the switch is saved; a refusal has the agent's own notice instead (every code tells one).
    agent.setToolPaused(toolKey, !paused).then(() => {
      if (paused) { showToast(`Your Inhouse agent can read ${name} again.`); return }
      showToast(`Access paused. Your Inhouse agent has stopped reading ${name}.`, { undo: () => { agent.setToolPaused(toolKey, false).catch(() => {}); clearToast() } })
    }, () => {}).finally(() => { if (alive.current) setWorking(null) })
  }
  async function disconnect(): Promise<void> {
    setConfirming(false)
    setWorking('disconnect')
    try {
      const { revoked } = await agent.disconnectTool(toolKey)
      showToast(revoked ? `${name} is disconnected.` : `${name} is disconnected, but its access wasn't removed on its side. Remove the app there too.`, revoked ? undefined : { icon: 'info', tier: 'stays' })
    } catch { /* told by the agent's notice: every code tells one */ } finally { if (alive.current) setWorking(null) }
  }

  const disconnectButton: ReactNode = (
    <Button key="disconnect" variant="ghost" size="lg" disabled={working !== null} onClick={() => setConfirming(true)}><BusyLabel busy={working === 'disconnect'} idle="Disconnect" doing="Disconnecting" /></Button>
  )
  const pauseButton: ReactNode = (
    <Button key="pause" variant="outline" size="lg" data-pause-toggle disabled={working !== null} onClick={flipPause}><BusyLabel busy={working === 'pause' && !paused} idle="Pause access" doing="Pausing" /></Button>
  )
  const confirm: ReactNode = confirming && (
    <Confirm label={`Disconnect ${name}`} title={`Disconnect ${name}?`} action="Disconnect" onCancel={() => setConfirming(false)} onConfirm={() => { void disconnect() }}>
      Your Inhouse agent stops reading {name} and its access is removed. You can connect it again any time.
    </Confirm>
  )
  return { working, setWorking, resume: flipPause, disconnectButton, pauseButton, confirm, flipPause, askDisconnect: () => setConfirming(true) }
}
