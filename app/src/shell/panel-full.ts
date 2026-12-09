// Whether the chat's side panel shows at full screen: when the person chose it, or when the window is too narrow for the
// panel beside the chat (`splitFits`). Then the panel covers the chat up to the sidebar and can't leave full screen until the
// window has room again or it's closed; the chat underneath keeps its place and its live answer.
import { useSyncExternalStore } from 'react'
import { shownPanel, useUi } from '../state/store'
import { splitFits } from '../state/pane-width'

const onResize = (fn: () => void) => {
  window.addEventListener('resize', fn)
  return () => window.removeEventListener('resize', fn)
}

export function usePanelFull(): { full: boolean; forced: boolean } {
  const shown = useUi(s => shownPanel(s) !== null)
  const phone = useUi(s => s.phone)
  const rail = useUi(s => s.sideCollapsed)
  const chosen = useUi(s => s.panelFull)
  const width = useSyncExternalStore(onResize, () => window.innerWidth)
  const forced = shown && !phone && !splitFits(width, rail)
  return { full: shown && (chosen || forced), forced }
}
