// The way to the Make images switch from where image making comes up: an Admin gets the link, a Member reads who can do it.
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import { useUi } from '../state/store'
import { Button } from '../ui'

export function ImagesSetting() {
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  if (me === null) return null
  if (!me.can.editBrandSettings) return <span data-images-setting className="text-sm text-muted-foreground">An Admin can turn this on</span>
  return (
    <Button data-images-setting variant="link" size="sm" className="h-auto px-0 text-brand-text" onClick={() => useUi.getState().openSettings('team-agent')}>Open image settings</Button>
  )
}
