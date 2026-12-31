// The bell's pop-up and the account menu: their triggers, which the sidebar draws at once. What they open to, and the
// phone's drawer, is in MenuPanels.tsx, outside Today's first load.
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useUi } from '../state/store'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PHONE_QUERY } from '../components/Composer'
import { menuPanels } from './menu-panels'

const closePop = () => useUi.getState().patch({ pop: null })

/**
 * The panels' code, once it is in. Loaded already (App.tsx asks for it as the app starts), it is there in the render
 * that opens the menu. A load that fails closes the menu (`close`) and says so, and the next open tries again.
 */
export function usePanels(open: boolean, what: string, close: () => void) {
  const [panels, setPanels] = useState(menuPanels.get)
  const now = panels ?? menuPanels.get()
  const wanted = open && now === undefined
  useEffect(() => {
    if (!wanted) return
    let here = true
    menuPanels.load().then(m => { if (here) setPanels(m) }, (e: unknown) => {
      console.warn(`Inhouse: could not load ${what}.`, e)
      if (!here) return
      close()
      useUi.getState().showToast(`Couldn't open ${what}. Reload and try again.`, { icon: 'info', tier: 'stays', key: 'menu-error' })
    })
    return () => { here = false }
  }, [wanted, what, close])
  return now
}

/**
 * The notifications pop-up. `children` is the bell: the pop-up opens from it and focus returns to it on close. The bell
 * sits in the sidebar's header, so the pop-up opens under it (`side` right in the collapsed rail).
 */
export function Notifications({ side = 'bottom', children }: { side?: 'bottom' | 'right'; children: ReactNode }) {
  const pop = useUi(s => s.pop)
  const patch = useUi(s => s.patch)
  const panels = usePanels(pop === 'notif', 'notifications', closePop)
  return (
    <Popover open={pop === 'notif'} onOpenChange={o => patch({ pop: o ? 'notif' : null })}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      {panels && <panels.NoticesPanel side={side} />}
    </Popover>
  )
}

/** The account menu. `children` is the trigger button (Settings in the sidebar); the menu opens above it. */
export function AccountMenu({ children }: { children: ReactNode }) {
  const pop = useUi(s => s.pop)
  const patch = useUi(s => s.patch)
  const openPop = useUi(s => s.openPop)
  const panels = usePanels(pop === 'me', 'the account menu', closePop)
  // The pop only clears if it is still 'me': an item may have opened another one (Help) already.
  // Where the menu opened: an item that moves to another page leaves focus there (the page focuses its heading).
  const openedOn = useRef('')
  // What RouteFocus (App.tsx `focusKey`) treats as a route: the page, plus a tool's key, plus the phone Settings menu.
  const focusSlug = () => {
    const [s, sub] = location.hash.slice(2).split('/')
    const menu = s === 'settings' && useUi.getState().setMenu && window.matchMedia(PHONE_QUERY).matches
    return s === 'tools' && sub ? `${s}/${sub}` : menu ? `${s}/menu` : s
  }
  // Whether the phone drawer holding the Settings button was open when the menu opened.
  const inDrawer = useRef(false)
  const onOpenChange = (o: boolean) => { if (o) { openedOn.current = focusSlug(); inDrawer.current = useUi.getState().sideOpen; openPop('me') } else if (useUi.getState().pop === 'me') patch({ pop: null }) }
  // Where focus goes when the menu closes. A window an item opened takes it, and so does a page an item moved to (its
  // heading). An item that closed the phone drawer holding the Settings button gives it to the Menu button that opened
  // the drawer. Otherwise it returns to the Settings button.
  const onCloseAutoFocus = (e: Event) => {
    const { pop: p, sideOpen, inviting } = useUi.getState()
    if (p === 'help' || inviting || focusSlug() !== openedOn.current) { e.preventDefault(); return }
    // The drawer may still be animating out here, so its state says whether the Settings button is going away.
    if (inDrawer.current && !sideOpen) {
      e.preventDefault()
      document.querySelector<HTMLElement>('[data-drawer-opener]')?.focus()
    }
  }
  return (
    <DropdownMenu modal={false} open={pop === 'me'} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild data-account-button>{children}</DropdownMenuTrigger>
      {panels && <panels.AccountPanel onCloseAutoFocus={onCloseAutoFocus} />}
    </DropdownMenu>
  )
}
