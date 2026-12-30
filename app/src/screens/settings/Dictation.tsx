// Dictation on this computer: whether the speech model is here, and removing it. Its state is this browser's own, so the
// row asks the dictation engine instead of the settings. Nothing shows where dictation can't run.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { DICTATION_MODEL_SIZE } from '../../../shared/dictation/model'
import type { DictationEngine } from '../../dictation/engine'
import { useUi } from '../../state/store'
import { Button, SectionHeader } from '../../ui'
import { useControlSize } from './control-size'
import { CARD, ROW_TEXT, ROW_TITLE, type Ask } from './SettingRow'

const nothing = () => () => undefined

/** The page's one engine, once this computer has said what it holds. Null until then, and where it can't say. */
function useEngine(): DictationEngine | null {
  const [engine, setEngine] = useState<DictationEngine | null>(null)
  useEffect(() => {
    let here = true
    void (async () => {
      const { theEngine } = await import('../../dictation/control')
      const e = await theEngine()
      if (!e.canRun()) return
      await e.ready()
      if (here) setEngine(e)
    })().catch((e: unknown) => { console.warn('Inhouse: could not ask about dictation.', e) })
    return () => { here = false }
  }, [])
  return engine
}

export function Dictation({ title, className, onAsk }: { title: string; className?: string; onAsk: (a: Ask) => void }) {
  const engine = useEngine()
  const status = useSyncExternalStore(engine?.subscribe ?? nothing, () => engine?.status() ?? null)
  const { button } = useControlSize()
  const [busy, setBusy] = useState(false)
  if (!engine || !status) return null
  const ready = status.state === 'ready'
  const words = ready
    ? `Your voice stays on this computer. The speech model uses about ${DICTATION_MODEL_SIZE}.`
    : status.state === 'down' || status.state === 'open' ? 'Setting it up now. You can carry on working.' : 'Not set up. Press the mic in the message box to set it up.'
  const remove = () => {
    setBusy(true)
    engine.remove().catch((e: unknown) => {
      console.error('Inhouse: could not remove dictation.', e)
      useUi.getState().showToast("Couldn't remove dictation. Close other Inhouse tabs and try again.", { icon: 'info', tier: 'error' })
    }).finally(() => setBusy(false))
  }
  return (
    <section aria-label={title} className={className}>
      <SectionHeader title={title} className="mb-2.75 px-0.5" />
      <div data-setting="Dictation" className={`${CARD} flex min-h-16 items-center gap-7 px-5 py-3.75`}>
        <div className="min-w-0 flex-1"><div className={ROW_TITLE}>Dictation</div><div className={ROW_TEXT}>{words}</div></div>
        {ready && <Button variant="outline" aria-label="Remove dictation" disabled={busy} {...button} onClick={() => onAsk({ title: 'Remove dictation from this computer?', text: `It frees about ${DICTATION_MODEL_SIZE}. You can set it up again from the mic.`, action: 'Remove', gives: true, go: remove })}>Remove</Button>}
      </div>
    </section>
  )
}
