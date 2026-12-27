// The demo's rules for the store check (sample-data/check-rules.json), listed, added and removed as the server does it
// (server/today/rules-store.ts). Loaded with the first read of them. In memory only, as the demo's fixes are.
import rulesRaw from '@sample/check-rules.json'
import type { AddCheckRule, AddedCheckRule, CheckRule } from '../../shared/contract/check-rules'
import { KIND_KEYS } from '../../shared/contract/today-kinds'
import { CHECK_RULES_MAX, KIND_REASONS } from '../../shared/contract/today-reasons'
import { sampleAt } from './data'
import { memberIdOf } from './mock-data'
import type { Instant } from './types'

const SAMPLE: readonly CheckRule[] = rulesRaw.rules.map(r => {
  const kind = KIND_KEYS.find(k => k === r.kind)
  if (!/^cr_[A-Za-z0-9_-]{22}$/.test(r.id)) throw new Error(`Sample data: the rule "${r.id}" needs an id like the server's.`)
  if (!kind || (KIND_REASONS[kind].bySku === true) !== r.skus.length > 0) throw new Error(`Sample data: the rule "${r.id}" isn't one the check could follow.`)
  return { ...r, kind, by: memberIdOf(r.by), at: sampleAt(`the rule "${r.id}"`, r.at) }
})

const same = (a: AddCheckRule, b: AddCheckRule) => a.kind === b.kind && a.words === b.words && [...a.skus].sort().join('\n') === [...b.skus].sort().join('\n')

export class MockCheckRules {
  private readonly host: { meId: string; record: (added: boolean) => void; now: () => Instant; /** The scenario's brand has had a check, so its team can have made rules. */ checked: () => boolean }
  private made: CheckRule[] = []
  private readonly removed = new Set<string>()
  private n = 0
  constructor(host: MockCheckRules['host']) { this.host = host }

  list(): CheckRule[] { return [...this.made, ...(this.host.checked() ? SAMPLE : [])].filter(r => !this.removed.has(r.id)) }
  /** Null: as many are open as a check can follow. */
  add(rule: AddCheckRule): AddedCheckRule | null {
    const open = this.list()
    const had = open.find(r => same(r, rule))
    if (had) return { rule: had, added: false }
    if (open.length >= CHECK_RULES_MAX) return null
    const made: CheckRule = { ...rule, id: `cr_made${String(++this.n).padStart(18, '0')}`, by: this.host.meId, at: this.host.now() }
    this.made = [made, ...this.made]
    this.host.record(true)
    return { rule: made, added: true }
  }
  remove(id: string): void {
    if (!this.list().some(r => r.id === id)) return
    this.removed.add(id)
    this.host.record(false)
  }
}
