// The app's columns on a desktop: the sidebar, the page's column and, beside an open chat, its side panel, as one resizable
// split (shadcn's Resizable, on react-resizable-panels). The library sizes the panes and runs the two handles (drag, the
// arrow keys, Home and End, the separator's ARIA values); this keeps the widths in this browser (pane-width.ts) and keeps
// the sidebar's collapse, a store choice, in step with the split.
// The split is always there, so the page's column is never remounted when the side panel opens or closes (a live answer
// and the reader's place hold). On a phone it holds the column only: the sidebar is a drawer there, and there is no panel.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { usePanelRef } from 'react-resizable-panels'
import type { Layout, LayoutChangedMeta } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useUi } from '../state/store'
import { CHAT_MIN_WIDTH, SIDEBAR_RAIL, SIDEBAR_WIDTH, SIDE_PANEL_WIDTH, fitWidths, readPanelWidth, readWidth, saveWidth, showSidebarWidth } from '../state/pane-width'
import { Sidebar } from './Sidebar'
import { usePanelFull } from './panel-full'

/** The panel's handle, a hairline between the two panes that neither of them gets (components/ui/resizable.tsx). */
const HANDLE = 1

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function AppSplit({ column, panel, slot }: {
  /** The page's column: the top bar and the page. */
  column: ReactNode
  /** Whether the chat's side panel shows (desktop only). */
  panel: boolean
  /** Takes the element the side panel portals into (Chats), and null when it goes. */
  slot: (el: HTMLDivElement | null) => void
}) {
  const phone = useUi(s => s.phone)
  const rail = useUi(s => s.sideCollapsed) && !phone
  const { full, forced } = usePanelFull()
  const group = useRef<HTMLDivElement>(null)
  const sidebar = usePanelRef()
  const pagePane = usePanelRef()
  const sidebarEl = useRef<HTMLDivElement>(null)
  const sidePanel = usePanelRef()

  // The phone drawer keeps the token's own width; on a desktop the sidebar's pane sets it as it resizes (below).
  useLayoutEffect(() => { if (phone) showSidebarWidth(null) }, [phone])

  // A collapse or an expand from the store (the toggle, the shortcut) moves the split; the panes ease while it runs
  // (index.css, data-side-moving), never during a drag. A collapse the split made itself (a drag past the sidebar's
  // least width, Enter or Home on its handle) is already there.
  const was = useRef(rail)
  useEffect(() => {
    if (was.current === rail) return
    was.current = rail
    const p = sidebar.current, g = group.current, el = sidebarEl.current
    if (!p || !g || !el || p.isCollapsed() === rail) return
    if (!reducedMotion()) {
      g.dataset.sideMoving = ''
      const done = (e: TransitionEvent) => {
        if (e.target !== el || e.propertyName !== 'flex-grow') return
        delete g.dataset.sideMoving
        el.removeEventListener('transitionend', done)
        el.removeEventListener('transitioncancel', done)
      }
      el.addEventListener('transitionend', done)
      el.addEventListener('transitioncancel', done)
    }
    if (rail) p.collapse()
    else p.resize(readWidth(SIDEBAR_WIDTH))
  }, [rail, sidebar])

  // What a person did to the split (a drag released, a key) is kept: the widths, and a collapse or expand of the sidebar.
  // Only the pane whose handle was used is kept: a drag past the chat's least width carries on into the pane beyond it
  // (the sidebar's handle narrows the panel, and the other way round), and that pane's width isn't one the person chose.
  // The handle used, by its label, is the one being dragged (the split marks it active until the release is reported) or
  // the one a key went to (focused).
  // A pane's px comes from its share, now: the panes are flex-basis 0 and grow by their shares of the room they fill
  // together, and that room is the same whether or not a key's resize has reached the page yet. (Read on a later frame
  // instead, a window resize in between could already have fitted the panes from the old kept width, and that was saved.)
  const changed = (layout: Layout, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction) { queueMicrotask(fitPanel); return }
    const g = group.current
    if (!g) return
    const used = (g.querySelector('[data-separator="active"]') ?? document.activeElement)?.ariaLabel
    const room = [...g.querySelectorAll<HTMLElement>(':scope > [data-panel]')].reduce((n, el) => n + el.getBoundingClientRect().width, 0)
    const px = (id: string) => layout[id] / 100 * room
    const s = sidebar.current
    if (s) {
      const collapsed = s.isCollapsed()
      if (!collapsed && used === 'Resize sidebar') saveWidth(SIDEBAR_WIDTH, px('sidebar-pane'))
      if (collapsed !== useUi.getState().sideCollapsed) useUi.getState().toggleSidebar()
    }
    // A forced panel's pane is 0 px wide (the panel covers the column instead): that isn't a width the person chose.
    if (sidePanel.current && !forced && used === 'Resize panel') saveWidth(SIDE_PANEL_WIDTH, px('side-panel-pane'))
  }

  // The panel opening at its kept width, or the window narrowing beside it, can leave too little room. The split then takes
  // it from the sidebar first and drops it to its rail on its own, while the store still says expanded, so the full sidebar
  // drew clipped in the rail. Instead the panel gives the room back, and takes it again as the window widens (fitWidths).
  const fitPanel = () => {
    const s = sidebar.current, c = pagePane.current, p = sidePanel.current
    if (!s || !c || !p) return
    const at = s.getSize().inPixels, pan = p.getSize().inPixels
    const width = at + c.getSize().inPixels + pan, side = readWidth(SIDEBAR_WIDTH)
    const w = fitWidths({ width, sidebar: at, panel: panel ? pan : null, rail, forced }, { sidebar: side, panel: readPanelWidth(width - side) })
    // The panel first, so the room it gives back is there for the sidebar (each in px; the chat takes the rest).
    if (w) { p.resize(w.panel); s.resize(w.sidebar) }
  }

  // The width the panel opens at, read as it opens: a default that changed on every window resize would register the pane
  // with the split again each time. From there fitPanel keeps it.
  const opensAt = useMemo(() => {
    if (!panel || forced) return 0
    return readPanelWidth(window.innerWidth - (useUi.getState().sideCollapsed ? SIDEBAR_RAIL : readWidth(SIDEBAR_WIDTH)) - HANDLE)
  }, [panel, forced])

  return (
    <ResizablePanelGroup id="app-split" elementRef={group} onLayoutChanged={changed} className="min-w-0 flex-1">
      {phone ? <Sidebar /> : (
        <ResizablePanel id="sidebar-pane" panelRef={sidebar} elementRef={sidebarEl} groupResizeBehavior="preserve-pixel-size"
          defaultSize={rail ? SIDEBAR_RAIL : readWidth(SIDEBAR_WIDTH)} minSize={SIDEBAR_WIDTH.min} maxSize={SIDEBAR_WIDTH.max}
          collapsible collapsedSize={SIDEBAR_RAIL}
          // The rows inside keep the sidebar's own width while it eases to the rail, so only an expanded width is shown.
          onResize={size => { if (!sidebar.current?.isCollapsed()) showSidebarWidth(Math.round(size.inPixels)) }}>
          <Sidebar />
        </ResizablePanel>
      )}
      {/* The rail has no handle. The column's hairline (side-rule) is the line, so this one shows only as it is used, and it
          takes no room (-mr-px): the page starts where the sidebar ends, as it always has. */}
      {!phone && <ResizableHandle aria-label="Resize sidebar" disabled={rail} hidden={rail} className="z-sidebar -mr-px bg-transparent" />}
      <ResizablePanel id="page-pane" panelRef={pagePane} minSize={CHAT_MIN_WIDTH}>{column}</ResizablePanel>
      {/* At full screen the panel covers the column and this handle; it can't be reached until the panel comes back. In a
          window too narrow for the split (forced), its pane takes no room, so the sidebar and the column keep theirs.
          The transparent ::before strip keeps the grab area on the panel side too, where the page's iframe starts. */}
      {panel && <ResizableHandle aria-label="Resize panel" disabled={full} hidden={full} className="z-raised bg-border before:absolute before:inset-y-0 before:left-full before:w-1" />}
      {panel && (
        <ResizablePanel id="side-panel-pane" panelRef={sidePanel} groupResizeBehavior="preserve-pixel-size"
          defaultSize={opensAt} minSize={forced ? 0 : SIDE_PANEL_WIDTH.min} maxSize={forced ? 0 : SIDE_PANEL_WIDTH.max}>
          <div ref={slot} data-panel-slot className="contents" />
        </ResizablePanel>
      )}
    </ResizablePanelGroup>
  )
}
