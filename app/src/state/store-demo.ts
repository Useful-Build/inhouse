// The demo's saved switches and the store's setDemo action.
import { agent, demo as demoControls } from '../agent'
import type { Scenario } from '../agent/types'
import { SCENARIOS } from '../agent/types'
import { setSetupHidden } from './setup-hidden'
import { openChatKey, own, without } from './store-types'
import type { Ambient, UiState, SetUi, GetUi, UiActions } from './store-types'

export const DEMO_KEY = 'inhouse.demo.switches.v1'
export const AMBIENTS: Ambient[] = ['When Inhouse agent works', 'Always', 'Off']
export type DemoSwitches = Pick<UiState, 'scenario' | 'ambient' | 'animateMark' | 'viewAs'>
/** Where a clean demo starts, and where Reset demo puts the scenario back. The demo has no stages, as the product. */
export const DEFAULT_DEMO: DemoSwitches = { scenario: 'Normal', ambient: 'Always', animateMark: true, viewAs: 'admin' }
/** Saved switches, keeping only values the app knows. */
export const loadDemo = (): DemoSwitches => {
  const d = DEFAULT_DEMO
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DEMO_KEY) ?? '{}')
    if (typeof raw !== 'object' || raw === null) return d
    const r = raw as Record<string, unknown>
    return {
      scenario: SCENARIOS.find(x => x === r.scenario) ?? d.scenario,
      // Earlier versions saved this switch as 'When Ava works' and then 'When agent works'.
      ambient: AMBIENTS.find(x => x === (r.ambient === 'When Ava works' || r.ambient === 'When agent works' ? 'When Inhouse agent works' : r.ambient)) ?? d.ambient,
      animateMark: typeof r.animateMark === 'boolean' ? r.animateMark : d.animateMark,
      viewAs: r.viewAs === 'member' ? 'member' : d.viewAs,
    }
  } catch (e) { console.warn('Inhouse demo: could not read switches.', e); return d }
}
export const saveDemo = (d: DemoSwitches) => {
  try { localStorage.setItem(DEMO_KEY, JSON.stringify(d)) }
  catch (e) { console.warn('Inhouse demo: could not save switches.', e) }
}

/**
 * The Setup hidden scenario is day one with the checklist hidden, which is the person's own choice (state/setup-hidden.ts):
 * picking it (or loading a demo saved on it) hides the checklist, and picking First day shows it again. Loading a demo
 * saved on First day keeps whatever the person chose, so Hide setup lasts through a reload.
 */
export const demoSetupHidden = (scenario: Scenario, picked: boolean) => {
  if (scenario === 'Setup hidden' || (picked && scenario === 'First day')) setSetupHidden(agent.read().meta.currentUser.id, scenario === 'Setup hidden')
}

export function demoSwitches(set: SetUi, get: GetUi): Pick<UiActions, 'setDemo'> {
  return {
    setDemo: p => {
      // With no chat picked (no chats when the page loaded), the open chat is the scenario's newest: when the switch
      // changes it, the old one's additions go to the stash and the new one's come out, so a save can't overwrite them.
      const was = openChatKey(get(), agent.read())
      set(p)
      const { scenario, ambient, animateMark, viewAs } = get()
      demoControls?.setDemo({ scenario, viewAs })
      if (demoControls) { saveDemo({ scenario, ambient, animateMark, viewAs }); if (p.scenario !== undefined) demoSetupHidden(scenario, true) }
      const now = openChatKey(get(), agent.read())
      if (now !== was) {
        set(s => {
          const all = was === null ? s.stash : { ...s.stash, [was]: { extras: s.extras, hidden: s.hidden } }
          const back = now === null ? undefined : own(all, now)
          return { stash: now === null ? all : without(all, now), extras: back?.extras ?? [], hidden: back?.hidden ?? {} }
        })
      }
    },
  }
}
