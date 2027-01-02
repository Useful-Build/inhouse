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
}

/**
 * The mode that is gone and the model it ran on, under the one id both had. No menu offers it and nothing new starts on it:
 * only work already started, Usage and Change history still name it.
 */
export const RETIRED = { id: 'haiku', label: 'Instant', model: 'Haiku 5.5' } as const
export const isRetired = (modeId: string): boolean => modeId === RETIRED.id

/** A choice in the message box: what it runs on and how hard it thinks until an Admin sets `tm:<id>:model` or `tm:<id>:effort`. */
export interface Mode {
  id: string
  label: string
  /** What `g:mode` holds for it, when that isn't its label. */
  savedAs?: string
  /** What it's for, in the message box. */
  sub: string
  /** The same with more room: its card in Settings, Models. */
  card: string
  /** What it's for in a word or two, where a mode takes over from the default. */
  use: string
  /** What the model it ships on costs beside the others: true of that model only (`modeSub`, `modeCard`). */
  cost?: string
  model: ModelKey
  effort: Effort
}

/**
 * Strongest first. An id is only a name: each was its model's when a mode was one fixed model, and it stays because settings
 * keys, stored turns and saved choices hold it. So the mode `fable` is Expert, and runs Opus. Expert was called Max, and a brand's
 * default is still saved under that name: a version from before the new one reads it too.
 */
export const MODES: readonly Mode[] = [
  { id: 'fable', label: 'Expert', savedAs: 'Max', sub: 'Hard problems.', card: 'Hard problems and long jobs.', use: 'Hard problems', cost: 'Costs the most.', model: 'opus', effort: 'xhigh' },
  { id: 'opus', label: 'Smart', sub: 'Best for everyday work.', card: 'Best for everyday work.', use: 'Everyday work', model: 'opus', effort: 'medium' },
  { id: 'sonnet', label: 'Fast', sub: 'Quick questions.', card: 'Quick, simple questions.', use: 'Quick questions', cost: 'Costs the least.', model: 'sonnet', effort: 'medium' },
]

/** What the brand's default (`g:mode`) is saved as for a mode, and the mode a saved one means: its name today or the one it was saved under. */
export const savedMode = (m: Pick<Mode, 'id' | 'label'>): string => MODES.find(x => x.id === m.id)?.savedAs ?? m.label
export const modeSavedAs = (saved: unknown): Mode | undefined => MODES.find(m => m.label === saved || m.savedAs === saved)

const withCost = (m: Mode, line: string, model: string): string => (m.cost && model === m.model ? `${line} ${m.cost}` : line)
/** The line under a mode's name in the message box while it runs on `model`, by its key. */
export const modeSub = (m: Mode, model: string): string => withCost(m, m.sub, model)
/** The same on its card in Settings, Models. */
export const modeCard = (m: Mode, model: string): string => withCost(m, m.card, model)
