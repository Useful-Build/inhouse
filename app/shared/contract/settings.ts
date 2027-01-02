// The settings registry: every key's scope, its value schema, and whether its value may be
// stored in the audit log as it is. Values keep the strings the settings page saves (its option labels), and the
// switches stay booleans, so a demo's saved state still parses.
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { ImageRefusalSchema } from './images.ts'
import { MemberIdSchema } from './members.ts'
import { IMAGE_MODEL_FACTS, imageOnKey, imageQualityKey } from '../image-models.ts'
import { MODEL_FACTS, MODES, RETIRED } from '../modes.ts'
import type { ModelKey, SettingRow, ValueRule } from './settings-table.ts'
import { CAP_PATTERN, EXACT_ROWS, PATTERN_ROWS, TIME_ZONE_PATTERN, capOk, parseCheckToolSet, parseConnectionSet, parseHostlist, settingRow } from './settings-table.ts'

export const SettingScopeSchema = z.enum(['personal', 'brand', 'technical'])
export type SettingScope = z.infer<typeof SettingScopeSchema>

/** A settings key as it travels in a path or an audit line: letters, digits, ':', '_' and '-'. */
export const SettingKeySchema = z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/)

/** Every value a setting holds: an option label or a short text, or a switch. */
export const SettingValueSchema = z.union([z.string(), z.boolean()])
export type SettingValue = z.infer<typeof SettingValueSchema>

export interface SettingSpec {
  scope: SettingScope
  value: z.ZodType<SettingValue>
  /** The value may be written to the audit log as it is; otherwise only its length and hash are (section 8). */
  auditSafe: boolean
}

/** The zod schema of a rule (settings-table.ts holds the rules as plain data). */
const zodOf = (rule: ValueRule): z.ZodType<SettingValue> => {
  switch (rule.t) {
    case 'bool': return z.boolean()
    case 'enum': return z.enum(rule.values as [string, ...string[]])
    case 'text': return z.string().trim().min(rule.min).max(rule.max)
    case 'cap': return z.string().regex(CAP_PATTERN).refine(v => capOk(v, rule.maxUsd, rule.minUsd), 'Out of range')
    case 'member': return z.union([MemberIdSchema, z.literal('anyone')])
    case 'hostlist': return z.string().refine(v => parseHostlist(v) !== null, 'Not a list of host names')
    case 'timezone': return z.string().regex(TIME_ZONE_PATTERN, 'Not a known time zone')
    case 'connections': return z.string().refine(v => parseConnectionSet(v) !== null, 'Not a list of connected tools')
    case 'checktools': return z.string().refine(v => parseCheckToolSet(v) !== null, 'Not a list of tools the check can leave out')
  }
}
const specOf = (row: SettingRow): SettingSpec => ({ scope: row.scope, value: zodOf(row.rule), auditSafe: row.auditSafe })

/** Built once per row, so `settingSpec` returns the same object for the same key. */
const SPECS = new Map<SettingRow, SettingSpec>()
const specFor = (row: SettingRow): SettingSpec => { let s = SPECS.get(row); if (!s) { s = specOf(row); SPECS.set(row, s) } return s }

/**
 * The spec of a settings key, or null when it isn't a setting. `p:<id>` (a role), `photo:<id>` and `d:support` (a grant)
 * are never settings, so no role, photo or grant can be written through the settings routes; `r:<name>` waits for routines.
 */
export function settingSpec(key: string): SettingSpec | null {
  const row = settingRow(key)
  return row ? specFor(row) : null
}

/** One example key per key pattern of settings-table.ts (`PATTERN_ROWS`), in its order. */
const PATTERN_EXAMPLES = ['tm:fable:effort', 'tm:fable:on', 'tm:fable:model', 'l:returns', 'a:0'] as const
if (PATTERN_EXAMPLES.length !== PATTERN_ROWS.length || PATTERN_ROWS.some(([re], i) => !re.test(PATTERN_EXAMPLES[i]))) {
  throw new Error('settings.ts: PATTERN_EXAMPLES must name one key per PATTERN_ROWS entry, in order')
}

/** One key per registry entry: every exact key, and an example of each key pattern. */
export const SETTING_KEY_EXAMPLES: readonly string[] = [...Object.keys(EXACT_ROWS), ...PATTERN_EXAMPLES]

/** Each exact key's name as the settings page shows it (src/screens/settings/content.ts), for the audit log's text. */
const SETTING_LABELS: Record<string, string> = {
  'g:name': 'Name', 'b:name': 'Brand name', 'g:theme': 'Theme', 'g:lang': 'Language', 'g:size': 'Text size', 'g:tz': 'Time zone',
  'n:wait': 'Approvals waiting',
  'm:learn': 'Learn from my tasks', 'm:ask': 'Require approval for all team rules', 's:cap': 'Monthly limit', 's:alert': 'Spending alert',
  's:job_cap': 'Limit for one background job', 's:currency': 'Display currency', 'stage': 'Stage', 'g:mode': 'Default model',
  'l:daily': 'Daily limit', 'l:restock': 'Largest restock', 'd:chats': 'Tasks', 'd:steps': 'Activity',
  't:max_turns': 'Max steps per answer', 't:webfetch': 'Websites Inhouse may open',
  't:websearch': 'Search the web', 't:webfetch_on': 'Open websites', 't:images': 'Make images', 't:webfetch_mode': 'Which websites Inhouse may open',
  't:customer_details': 'Customer details',
  't:mcp_writes': 'Changes in connected tools', // retired with its switch (one-door slice 4): old audit lines still name it
  't:mcp_member_approve': 'Members can use changes',
  't:check_off': 'Tools the store check leaves out',
  't:price_drop': 'Largest price drop',
  't:discount_uses': 'Most uses of a discount code', 't:discount_days': 'Longest a discount code may last',
  'im:default': 'Default image model', 'im:day': 'Images a day',
  ...Object.fromEntries(IMAGE_MODEL_FACTS.flatMap(m => [[imageOnKey(m.key), m.name], ...(m.qualities ? [[imageQualityKey(m.key), `Quality for ${m.name}`]] : [])])),
}

/** A key's readable name: the page's label for an exact key, a described one for a key pattern, else null. */
export function settingLabel(key: string): string | null {
  if (Object.hasOwn(SETTING_LABELS, key)) return SETTING_LABELS[key]
  let m = /^tm:([^:]+):(effort|on|model)$/.exec(key)
  if (m) {
    // By the name people see: a mode's id reads like a model it no longer names.
    const label = [...MODES, RETIRED].find(x => x.id === m![1])?.label ?? m[1]
    return m[2] === 'effort' ? `Effort for ${label}` : m[2] === 'model' ? `Model for ${label}` : label
  }
  if ((m = /^a:(\d+)$/.exec(key))) return `Approver for rule ${Number(m[1]) + 1}`
  if ((m = /^l:([^:]+)$/.exec(key))) return `Job ${m[1]} may finish by itself`
  return null
}

/** A stored value as the page shows it, for a key whose values are short names of our own. */
export function settingValueLabel(key: string, value: string): string {
  if (/^tm:[^:]+:model$/.test(key)) return value === RETIRED.id ? RETIRED.model : Object.hasOwn(MODEL_FACTS, value) ? MODEL_FACTS[value as ModelKey].name : value
  if (key === 'im:default') return IMAGE_MODEL_FACTS.find(m => m.key === value)?.name ?? value
  return IMAGE_MODEL_FACTS.find(m => imageQualityKey(m.key) === key)?.qualities?.find(q => q.value === value)?.label ?? value
}

/** A setting as the API serves it. Never set: `value` null, `rev` 0, no time or author. Reset to null: `rev` still counts up. */
export const SettingRecordSchema = z.object({
  key: SettingKeySchema,
  value: SettingValueSchema.nullable(),
  rev: z.number().int().min(0),
  updatedAt: InstantSchema.nullable(),
  updatedBy: MemberIdSchema.nullable(),
})
export type SettingRecord = z.infer<typeof SettingRecordSchema>

/** `PUT /api/settings/<scope>/:key`: the value (checked against the key's spec, or null to reset) and the rev last read. */
export const SettingWriteInputSchema = z.object({ value: z.unknown(), ifRev: z.number().int().min(0).max(999_999_999) }).strict()
  .refine(v => v.value !== undefined, { path: ['value'], message: 'Required (null resets)' })

/** `GET /api/settings/<scope>`: every key of the scope that has a value or a history. A key not listed was never set (rev 0). */
export const SettingsListSchema = z.object({
  items: z.array(SettingRecordSchema),
  /** The brand's list only: its logo (`BrandLogoSchema`). Missing from the other scopes and from an older server. */
  logoUrl: z.string().nullable().optional(),
  /**
   * The brand's list only: whether an image provider is set up, so images can be made while `t:images` is on. It says nothing of
   * the provider's credits, which only a real call can tell. Missing from the other scopes and from an older server.
   */
  imagesReady: z.boolean().optional(),
  /** The brand's list only: why the provider turned down the last picture tried. Missing once one works, and before any was refused. */
  imageRefusal: ImageRefusalSchema.optional(),
  /** The brand's list only: how many pictures it made today, cut-outs and the ones being made included. Missing from an older server. */
  imagesToday: z.number().int().min(0).optional(),
})

/** `PUT` and `DELETE /api/brand/logo`, and a refusal's `current`: the Worker's URL for the brand's logo as it is now, with its version, or null. */
export const BrandLogoSchema = z.object({ logoUrl: z.string().nullable() })
export type BrandLogo = z.infer<typeof BrandLogoSchema>
