// What to do about image making where it comes up. An Admin gets the link to its switch; a Member reads who can turn it on
// while it's off. Not set up, or refused by the provider, is nobody's switch to flip, so both read who to write to.
import { useSyncExternalStore } from 'react'
import { agent } from '../agent'
import { useUi } from '../state/store'
import type { ImageMaking } from '../state/image-making'
import { SUPPORT_LINE } from '../../shared/support-contact'
import { Button } from '../ui'
import { IMAGE_MODELS_TITLE } from './settings/menu'

const openImages = () => {
  const { openSettings, patch } = useUi.getState()
  openSettings('team-modes')
  patch({ setGroup: IMAGE_MODELS_TITLE })
}

export function ImagesSetting({ making }: { making: ImageMaking }) {
  const admin = useSyncExternalStore(agent.subscribe, agent.me)?.can.editBrandSettings
  return (
    <>
      {making !== 'on' && making !== 'off' && <span className="text-sm font-normal text-muted-foreground">{SUPPORT_LINE}</span>}
      {admin === false && making === 'off' && <span className="text-sm text-muted-foreground">An Admin can turn this on</span>}
      {admin && <Button variant="link" size="sm" className="h-auto px-0 text-brand-text" onClick={openImages}>Open image settings</Button>}
    </>
  )
}
