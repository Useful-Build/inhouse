// The composer's side of dictation. Everything that does the work (src/dictation/ui.tsx and what it imports) loads on the
// first press of the mic, so the page's first load carries only this.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { DictationControl } from '../dictation/control'
import { COULD_NOT_START, IDLE_VIEW, type DictationHost } from '../dictation/view'
import { chunk } from '../lib/lazy-route'
import { useUi } from '../state/store'

const parts = chunk(() => import('../dictation/ui'))
const nothing = () => () => {}
const idle = () => IDLE_VIEW

/** `ui` holds the parts to draw once they're here. `host` may read anything of the latest render. */
export function useDictation(host: DictationHost) {
  const latest = useRef(host)
  useLayoutEffect(() => { latest.current = host })
  const [control, setControl] = useState<DictationControl | null>(null)
  const made = useRef<DictationControl | null>(null)
  const loading = useRef(false)
  const make = useRef(() => {
    const ui = parts.get()
    if (!ui) return
    const h = latest
    made.current = new ui.DictationControl({
      flex: () => h.current.flex(), open: () => h.current.open(), box: () => h.current.box(), field: () => h.current.field(), value: () => h.current.value(),
      set: value => h.current.set(value), scope: () => h.current.scope(), names: () => h.current.names(),
    })
    setControl(made.current)
  })
  const here = useRef(false)
  // Loaded by another composer already: this one shows a running download on its mic from the start.
  useEffect(() => {
    here.current = true
    make.current()
    return () => { here.current = false; made.current?.dispose(); made.current = null; setControl(null) }
  }, [])
  const press = async () => {
    if (loading.current) return
    const pressedIn = latest.current.scope()
    if (!made.current) {
      loading.current = true
      try {
        await parts.load()
      } catch (e) {
        console.error(e)
        useUi.getState().showToast(COULD_NOT_START, { icon: 'error' })
        return
      } finally {
        loading.current = false
      }
      if (here.current && !made.current) make.current()
    }
    // They may have opened another conversation while the parts loaded: the press was for the last one.
    if (latest.current.scope() === pressedIn) await made.current?.press()
  }
  // A chat's composer stays on the page from one task to the next.
  const scope = host.scope()
  useEffect(() => { made.current?.moved() }, [scope])
  const view = useSyncExternalStore(control?.subscribe ?? nothing, control?.view ?? idle)
  return { ui: control && parts.get(), control, view, press }
}
