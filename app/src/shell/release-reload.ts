// A tab left open across a release reloads itself once, at a quiet moment: hidden, or left alone for a minute, with
// nothing typed, attached, answering, being saved or open over the page. The saved session and the hash bring the person
// back where they were.
import { newerRelease, reloadHeld } from '../release'
import { hasHeldFiles } from '../state/pending-files'
import { useUi } from '../state/store'
import { chatAnswering } from '../state/store-types'

export const IDLE_MS = 60_000
const CHECK_MS = 5_000
const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel', 'touchstart'] as const
const key = (id: string) => `inhouse.release-reload.${id}`

/** Whether a reload now would lose something, or only show the browser's offline page. */
function busy(): boolean {
  if (!navigator.onLine || reloadHeld() || hasHeldFiles()) return true
  const s = useUi.getState()
  if (s.chatDraft.trim() !== '' || s.todayDraft.trim() !== '') return true
  if (Object.keys(s.runs).some(id => chatAnswering(s, id))) return true
  // A field outside the composer the person is in the middle of.
  const field = document.activeElement
  if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value !== '') return true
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
  document.addEventListener('visibilitychange', check)
  const timer = setInterval(check, CHECK_MS)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', check)
    for (const type of INPUTS) window.removeEventListener(type, touch, { capture: true })
  }
}
