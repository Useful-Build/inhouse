// A tab left open across a release reloads itself once, at a quiet moment: hidden, or left alone for a minute, with
// nothing typed in any field still on the page, attached, answering, being saved, open over the page or still to undo. The saved session and the hash bring the person
// back where they were.
import { newerRelease, reloadHeld } from '../release'
import { hasHeldFiles } from '../state/pending-files'
import { useUi } from '../state/store'
import { chatAnswering } from '../state/store-types'

export const IDLE_MS = 60_000
const CHECK_MS = 5_000
const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel', 'touchstart'] as const
const key = (id: string) => `inhouse.release-reload.${id}`

/**
 * Every field the person has typed or worked in. Forms keep their words in the page alone, so one holds the reload for as
 * long as it is on screen with text, focused or not. A frame's words can't be read from outside, so one that was used
 * holds it for as long as it is there.
 */
const typedIn = new Set<HTMLElement>()
const noteTyped = (e: Event) => {
  const f = e.target
  if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement || (f instanceof HTMLElement && f.closest('[contenteditable]:not([contenteditable="false"])'))) typedIn.add(f as HTMLElement)
}
// The window loses focus when it moves into a frame.
const noteFrame = () => { if (document.activeElement instanceof HTMLIFrameElement) typedIn.add(document.activeElement) }
const holdsWords = (f: HTMLElement): boolean =>
  f instanceof HTMLIFrameElement || (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement ? f.value : f.textContent ?? '') !== ''

/** Whether a reload now would lose something, or only show the browser's offline page. */
function busy(): boolean {
  if (!navigator.onLine || reloadHeld() || hasHeldFiles()) return true
  const s = useUi.getState()
  if (s.chatDraft.trim() !== '' || s.todayDraft.trim() !== '') return true
  // An Undo is only in its toast: once that is gone, nothing on the page can take the change back.
  if (s.toasts.some(t => t.undo)) return true
  if (Object.keys(s.runs).some(id => chatAnswering(s, id))) return true
  for (const f of typedIn) if (!f.isConnected) typedIn.delete(f)
  if ([...typedIn].some(holdsWords)) return true
  const focused = document.activeElement
  if (focused instanceof HTMLElement && (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement || focused instanceof HTMLIFrameElement) && holdsWords(focused)) return true
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
}

/** Once per newer build, whatever the reloaded page then says: a reload can't loop. */
function firstFor(id: string): boolean {
  try {
    if (sessionStorage.getItem(key(id)) !== null) return false
    sessionStorage.setItem(key(id), '1')
  } catch (err) {
    console.warn('Inhouse: could not keep the reload stamp, not reloading.', err)
    return false
  }
  return true
}

/** Watches for the quiet moment; answers the way to stop. */
export function installReleaseReload(reload: () => void = () => location.reload()): () => void {
  let touched = Date.now()
  const touch = () => { touched = Date.now() }
  const check = () => {
    const id = newerRelease()
    if (id === null || (!document.hidden && Date.now() - touched < IDLE_MS) || busy() || !firstFor(id)) return
    reload()
  }
  for (const type of INPUTS) window.addEventListener(type, touch, { capture: true, passive: true })
  window.addEventListener('input', noteTyped, { capture: true })
  window.addEventListener('blur', noteFrame)
  document.addEventListener('visibilitychange', check)
  const timer = setInterval(check, CHECK_MS)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('input', noteTyped, { capture: true })
    window.removeEventListener('blur', noteFrame)
    typedIn.clear()
    for (const type of INPUTS) window.removeEventListener(type, touch, { capture: true })
  }
}
