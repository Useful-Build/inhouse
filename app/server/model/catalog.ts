// The model catalogue (p3-design 4.9 and 8.2): the models a turn may run on, their API ids and prices, and
// `resolveModel`, the one function route 29 (send a turn) and route 38 (the model list) decide a model with, from the mode
// the person picked (shared/modes.ts) and the brand's settings.
// A missing price returns `model_off` so every selectable model can be priced by the spend gate.
//
// Prices: https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-21). Fable 5.2, Opus 5.6 and Sonnet 5.6
// have no long-context premium ("include the full 1M token context window at standard pricing"). Haiku 5.5 "is priced
// by prompt length: a request whose prompt is over 100,000 tokens pays higher prices. A request's prompt length counts
// all of its input tokens, including cache reads and cache writes", and the higher card covers output too. Web search
// "$10 USD per 1,000 searches". Fast mode (2x on Fable 5.2) and `inference_geo: "us"` (1.1x) are priced
// on that page but not offered here (p3-design 9, CHOICE: refused, so no multiplier enters a worst case); `global` is
// the standard price ("`inference_geo: \"global\"` (default) uses standard pricing").
import type { Effort } from '../../shared/contract/common.ts'
import type { ErrorReason } from '../../shared/contract/common.ts'
import { EFFORT_LABELS } from '../../shared/contract/settings-table.ts'
import type { ModelKey } from '../../shared/contract/settings-table.ts'
import { MODEL_FACTS, MODES, RETIRED, isRetired } from '../../shared/modes.ts'
import type { Mode } from '../../shared/modes.ts'

/** One input-token tier of a model's price card (8.3). Rates in micro-USD per million tokens. */
export interface PriceTier {
  /** The tier applies to calls whose total input (input + cache reads + cache writes) is at most this; null: no bound. */
  uptoInputTokens: number | null
  input: number
  output: number
  cacheWrite5m: number
  cacheWrite1h: number
  cacheRead: number
}

/** A model's price card (8.3). */
export interface Price {
  tiers: readonly PriceTier[]
  /** null: fast mode is refused for this model. */
  fastModeMultiplier: number | null
  /** `inference_geo` values priced for this model; a geo not listed is refused. */
  geoMultipliers: Readonly<Record<string, number>>
  /** Micro-USD per web search use. */
  webSearchPerUse: number
}

export interface CatalogModel {
  /** Its short key, the value of `tm:<mode>:model`. Never a mode's id, though the two are spelled alike: several modes may run one model. */
  id: ModelKey | typeof RETIRED.id
  name: string
  /** The Messages API model id. */
  apiId: string
  /**
   * The ids this entry ran on before, at the same price card. No new turn starts on one, but a turn that did can wait
   * days on a question or an approval, and it finishes on the model it started with (`modelByApiId`).
   * To go back a version, swap the ids and keep every ceiling below: a turn waiting on the newer id needs them too.
   */
  formerApiIds?: readonly string[]
  /** When null, no mode runs on it. */
  price: Price | null
}

/** Micro-USD per million tokens from US dollars per million tokens. */
function usd(perMTok: number): number {
  return Math.round(perMTok * 1_000_000)
}

/** No fast mode, standard geo only, $10 per 1,000 searches. */
const NO_MODIFIERS = { fastModeMultiplier: null, geoMultipliers: { global: 1 }, webSearchPerUse: 10_000 } as const

/** A one-tier card (no long-context premium). */
function card(input: number, output: number, cacheWrite5m: number, cacheWrite1h: number, cacheRead: number): Price {
  return { tiers: [{ uptoInputTokens: null, input, output, cacheWrite5m, cacheWrite1h, cacheRead }], ...NO_MODIFIERS }
}

/** Strongest first. */
export const CATALOG: readonly CatalogModel[] = [
  { id: 'fable', name: MODEL_FACTS.fable.name, apiId: 'claude-fable-5-2', price: card(usd(8), usd(40), usd(10), usd(16), usd(0.2)) },
  { id: 'opus', name: MODEL_FACTS.opus.name, apiId: 'claude-opus-5-6', formerApiIds: ['claude-opus-5-5'], price: card(usd(4), usd(20), usd(5), usd(8), usd(0.2)) },
  { id: 'sonnet', name: MODEL_FACTS.sonnet.name, apiId: 'claude-sonnet-5-6', formerApiIds: ['claude-sonnet-5-5'], price: card(usd(2), usd(10), usd(2.5), usd(4), usd(0.1)) },
  {
    // No mode runs on it any more: turns that started on it, or with it beside them, still finish, and are priced.
    id: RETIRED.id, name: RETIRED.model, apiId: 'claude-haiku-5-5',
    price: {
      tiers: [
        { uptoInputTokens: 100_000, input: usd(0.1), output: usd(0.5), cacheWrite5m: usd(0.125), cacheWrite1h: usd(0.2), cacheRead: usd(0.01) },
        { uptoInputTokens: null, input: usd(0.5), output: usd(2.5), cacheWrite5m: usd(0.625), cacheWrite1h: usd(1), cacheRead: usd(0.05) },
      ],
      ...NO_MODIFIERS,
    },
  },
]

/** The entry a Messages API id belongs to, today's or a former one; undefined for an id the catalogue never had. */
export const modelByApiId = (apiId: unknown): CatalogModel | undefined =>
  CATALOG.find(m => m.apiId === apiId || m.formerApiIds?.some(id => id === apiId))

/**
 * The per-turn ceilings (`:turnCeiling`, p3-design 9; Wasim, item 22 E2, 2026-11-20), in micro-USD, by API id: 4 x the
 * model's single-call worst case at the input bound (700,000 tokens at the 1-hour cache-write rate, 32,000 output
 * tokens, 5 searches) + $2.00, former ids included. One constant table; pricing.test.ts recomputes each from literal rates.
 */
export const TURN_CEILING_MICRO: Readonly<Record<string, number>> = {
  'claude-fable-5-2': 52_120_000,
  'claude-opus-5-6': 27_160_000,
  'claude-opus-5-5': 27_160_000,
  'claude-sonnet-5-6': 14_680_000,
  'claude-sonnet-5-5': 14_680_000,
  'claude-haiku-5-5': 5_320_000,
}

/** The Settings page's effort labels (settings-table.ts `EFFORT_LABELS`) to the engine's efforts, in the same order. */
export const EFFORT_BY_LABEL: Readonly<Record<(typeof EFFORT_LABELS)[number], Effort>> = {
  Low: 'low', Medium: 'medium', High: 'high', 'Extra high': 'xhigh', Highest: 'max',
}

/** The brand's technical settings, as stored: key to value (a missing key was never set). */
export type SettingsView = Readonly<Record<string, string | boolean | null | undefined>>

export interface ResolvedModel {
  mode: Mode
  model: CatalogModel
  effort: Effort
  /** The API id the engine's background calls and the chat's title use (`SIDE_MODEL`, or the turn's model when it has no price). */
  sideApiId: string
}

export type ModelRefusal = { code: 'invalid' } | { code: 'forbidden'; reason: Extract<ErrorReason, 'model_off'> }

/** Switched off only when `tm:<id>:on` is exactly `'off'`; a missing key or `'on'` is on (as derive.ts reads it). */
const isOn = (modeId: string, settings: SettingsView) => settings[`tm:${modeId}:on`] !== 'off'

/** The model a new turn's background calls run on. No mode's switch reaches it: with Fast off it still does them, not the turn's dearer model. */
const SIDE_MODEL: ModelKey = 'sonnet'

/** Whether a turn may make its background calls on `apiId`: a model we can price, the one a turn was stored with before today's included. */
export const sideModelOn = (apiId: string): boolean => (modelByApiId(apiId)?.price ?? null) !== null

/**
 * The cheap model a dearer turn's `researcher` runs on (Sonnet), or null when the brand has Fast off. Never the model an
 * Admin gave Fast: Fast on Opus must not put every helper on Opus.
 */
export function helperModel(settings: SettingsView, catalog: readonly CatalogModel[] = CATALOG): string | null {
  const model = catalog.find(m => m.id === 'sonnet')
  return model && model.price !== null && isOn(model.id, settings) ? model.apiId : null
}

/**
 * What a turn runs on, from the mode's id and the brand's settings: an unknown mode → `invalid`; one switched off or gone
 * (`RETIRED`), or with no priced model → `forbidden`/`model_off`. The model is `tm:<id>:model`'s when it's one a mode may
 * run on and we can price, else the mode's own; the effort is `tm:<id>:effort`'s label, else the mode's own.
 * `catalog` is for tests only (a priced copy); every caller uses the default.
 */
export function resolveModel(
  modeId: string, settings: SettingsView, catalog: readonly CatalogModel[] = CATALOG,
): ResolvedModel | { refused: ModelRefusal } {
  if (isRetired(modeId)) return { refused: { code: 'forbidden', reason: 'model_off' } }
  const mode = MODES.find(m => m.id === modeId)
  if (!mode) return { refused: { code: 'invalid' } }
  const priced = (key: unknown) => catalog.find(m => m.id === key && m.id !== RETIRED.id && m.price !== null)
  const model = priced(settings[`tm:${mode.id}:model`]) ?? priced(mode.model)
  if (!model || !isOn(mode.id, settings)) return { refused: { code: 'forbidden', reason: 'model_off' } }
  const label = settings[`tm:${mode.id}:effort`]
  const effort = typeof label === 'string' && Object.hasOwn(EFFORT_BY_LABEL, label)
    ? EFFORT_BY_LABEL[label as keyof typeof EFFORT_BY_LABEL]
    : mode.effort
  return { mode, model, effort, sideApiId: priced(SIDE_MODEL)?.apiId ?? model.apiId }
}

/**
 * The model a turn under way asks for, when it may still call it under the brand's settings now: its own by the switch of
 * the mode it runs in (one that is gone included, so a turn that started on it finishes), its side model by none, and its
 * helpers' by the switch of the mode spelled like it (`helperModel`). Null: off, or a model the catalogue doesn't know.
 */
export function modelStillOn(apiId: string, turn: { model: string; sideModel: string; pickerId?: string }, settings: SettingsView): CatalogModel | null {
  const entry = modelByApiId(apiId)
  if (!entry || entry.price === null) return null
  if (apiId !== turn.model && apiId === turn.sideModel) return entry
  const mode = apiId === turn.model ? turn.pickerId ?? entry.id : entry.id
  return (isRetired(mode) || MODES.some(m => m.id === mode)) && isOn(mode, settings) ? entry : null
}

/** Whether `a` is a weaker, cheaper model than `b` (API ids, former ones included): the catalogue is strongest first. */
export function weakerModel(a: string, b: string): boolean {
  const rank = (apiId: string) => CATALOG.indexOf(modelByApiId(apiId)!)
  return rank(a) > rank(b)
}
