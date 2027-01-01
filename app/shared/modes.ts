// The modes the message box offers and the models one can run on, as the server, the Settings page and Change history all
// name them. Plain code, no zod: the app's first load carries it. What a model costs and its API ids are the server's
// (server/model/catalog.ts).
import type { Effort } from './contract/common.ts'
import type { ModelKey } from './contract/settings-table.ts'

/** Each model's name and what it's good for, as the Model column offers it. */
export const MODEL_FACTS: Readonly<Record<ModelKey, { name: string; use: string }>> = {
  fable: { name: 'Fable 5.2', use: 'The largest model. Slowest.' },
  opus: { name: 'Opus 5.6', use: 'Strong on business work.' },
  sonnet: { name: 'Sonnet 5.6', use: 'Quicker and cheaper.' },
  haiku: { name: 'Haiku 5.5', use: 'Fastest. Simple jobs only.' },
}

/** A choice in the message box: what it runs on and how hard it thinks until an Admin sets `tm:<id>:model` or `tm:<id>:effort`. */
export interface Mode {
  id: string
  label: string
  sub: string
  /** What the model it ships on costs beside the others: true of that model only (`modeSub`). */
  cost?: string
  model: ModelKey
  effort: Effort
}

/**
 * Strongest first. An id is only a name: each was its model's when a mode was one fixed model, and it stays because settings
 * keys, stored turns and saved choices hold it. So the mode `fable` is Max, and runs Opus.
 */
export const MODES: readonly Mode[] = [
  { id: 'fable', label: 'Max', sub: 'Complex problems and long jobs', cost: 'Highest cost', model: 'opus', effort: 'xhigh' },
  { id: 'opus', label: 'Smart', sub: 'Best for everyday work', model: 'opus', effort: 'medium' },
  { id: 'sonnet', label: 'Fast', sub: 'Quick, reliable answers', cost: 'Lower cost', model: 'sonnet', effort: 'medium' },
  { id: 'haiku', label: 'Instant', sub: 'Simple lookups and sorting', cost: 'Lowest cost', model: 'haiku', effort: 'low' },
]

/** The line under a mode's name while it runs on `model`. */
export const modeSub = (m: Mode, model: ModelKey): string => (m.cost && model === m.model ? `${m.sub} · ${m.cost}` : m.sub)
