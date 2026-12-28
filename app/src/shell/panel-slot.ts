// Where the chat's side panel goes: a slot in the split's last pane, beside the page's column (shell/split.tsx), so the
// split runs the window's full height and the top bar stays over the chat. Null until the slot mounts, and on a phone (no panel there).
import { createContext, type ReactNode } from 'react'

export const PanelSlot = createContext<HTMLElement | null>(null)

/** The app's banner, for the screen that draws it inside its own header. Handed down, so that screen's chunk imports nothing from the top bar. */
export const BannerSlot = createContext<ReactNode>(null)
