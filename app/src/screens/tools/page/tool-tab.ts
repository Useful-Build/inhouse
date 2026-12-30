// Which tab a connector's page is on. A link can ask for one (a card's "Permissions", an old Settings address), also while the
// page is already open, so the ask is read whenever it comes and then cleared: the next tool's page starts on its own first tab.
import { useEffect, useState } from 'react'
import { useUi } from '../../../state/store'
import type { ToolTab } from './view'

export function useToolTab(): [ToolTab, (tab: ToolTab) => void] {
  const asked = useUi(s => s.toolTab)
  const [tab, setTab] = useState<ToolTab>(asked ?? 'overview')
  useEffect(() => {
    if (asked === null) return
    setTab(asked)
    useUi.getState().patch({ toolTab: null })
  }, [asked])
  return [tab, setTab]
}
