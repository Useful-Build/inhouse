// Deleting a brand skill: it asks first, in the page's own window (never the browser's confirm()).
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../agent'
import { useUi } from '../state/store'
import { Confirm } from '../ui/fields'

/** `shared`: the whole team uses it, so the question says so. `ask` opens the question, `question` is it while it's asked, `busy` while the delete is on its way. */
export function useSkillDelete(name: string, { shared = false, onDeleted }: { shared?: boolean; onDeleted?: () => void } = {}): { ask: () => void; busy: boolean; question: ReactNode } {
  const showToast = useUi(s => s.showToast)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const remove = () => {
    setAsking(false)
    setBusy(true)
    agent.deleteSkill(name).then(
      () => { onDeleted?.(); showToast(`Deleted "${name}".`, { icon: 'delete' }) },
      // The client has told the person why (a notice); the skill stays.
      (err: unknown) => console.warn(`Inhouse: could not delete ${name}.`, err instanceof Error ? err.message : err),
    ).finally(() => { if (alive.current) setBusy(false) })
  }
  return {
    ask: () => setAsking(true),
    busy,
    question: asking && (
      <Confirm label="Delete skill" title={`Delete "${name}"?`} action="Delete skill" onCancel={() => setAsking(false)} onConfirm={remove}>
        Inhouse stops using it{shared && ' for everyone on the team'} from the next task. This can't be undone.
      </Confirm>
    ),
  }
}
