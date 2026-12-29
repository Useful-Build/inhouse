// What a card's menu offers: Pause or Resume access, Disconnect and Remove on a connected one, Remove alone on a connect left
// unfinished, each only where its own page offers it, done and said the same way. A Member's card has none.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { Confirm } from '../../ui/fields'
import { Spinner } from '@/components/ui/spinner'
import { CardMenu } from '../plugin-card'
import type { CardAction } from '../plugin-card'
import { useControls } from './page/use-controls'
import { removeWords, removedText } from './page/view'

const DOING = { pause: 'Changing access', disconnect: 'Disconnecting', remove: 'Removing' } as const

export interface CardRights {
  /** Inhouse reads it now. */
  pause: boolean
  /** Someone paused it. */
  resume: boolean
  disconnect: boolean
  /** The connection Remove deletes, and whether it signs out of the tool first. */
  remove: { id: string; signsOut: boolean } | null
}

/**
 * `menu`: the card's "more" button, or null with nothing to offer. `busy`: what shows while one of them is on its way.
 * `question`: Disconnect's or Remove's, while it's asked.
 */
export function useCardMenu({ toolKey, name, rights }: { toolKey: string; name: string; rights: CardRights }): { menu: ReactNode; busy: ReactNode; question: ReactNode } {
  const showToast = useUi(s => s.showToast)
  const { working, setWorking, flipPause, askDisconnect, confirm } = useControls({ toolKey, name, paused: rights.resume, keeps: rights.remove !== null })
  const [removing, setRemoving] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const { remove } = rights
  const removeNow = async () => {
    if (remove === null) return
    setRemoving(false)
    setWorking('remove')
    try {
      const { revoked } = await agent.connections.remove(remove.id)
      const gone = revoked || !remove.signsOut
      showToast(removedText(name, gone), gone ? undefined : { icon: 'info', tier: 'stays' })
    } catch { /* told by the agent's notice: every code tells one */ } finally { if (alive.current) setWorking(null) }
  }
  const items: CardAction[] = [
    ...(rights.pause ? [{ icon: 'pause_circle', label: 'Pause access', go: flipPause }] : []),
    ...(rights.resume ? [{ icon: 'play_circle', label: 'Resume access', go: flipPause }] : []),
    ...(rights.disconnect ? [{ icon: 'link_off', label: 'Disconnect', go: askDisconnect, asks: true }] : []),
    ...(remove !== null ? [{ icon: 'delete', label: 'Remove', go: () => setRemoving(true), asks: true, destructive: true }] : []),
  ]
  const words = remove === null ? null : removeWords(name, remove.signsOut)
  return {
    menu: items.length > 0 ? <CardMenu name={name} items={items} busy={working !== null} /> : null,
    busy: working === null ? null : <span className="flex w-8 justify-center text-muted-foreground"><Spinner label={DOING[working]} className="size-4.5" /></span>,
    question: <>
      {confirm}
      {removing && words !== null && (
        <Confirm label={`Remove ${name}`} title={`Remove ${name}?`} action="Remove" onCancel={() => setRemoving(false)} onConfirm={() => { void removeNow() }}>
          <span className="block">{words.text}</span>
          <span className="mt-2.5 block">{words.also}</span>
        </Confirm>
      )}
    </>,
  }
}
