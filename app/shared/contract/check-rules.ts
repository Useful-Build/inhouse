// The team's rules for the store check (routes 191 to 193): each leaves matching records out of one problem kind, and is
// made only once a person confirms its sentence (today-reasons.ts `ruleSentence`).
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { MemberIdSchema } from './members.ts'
import { KIND_KEYS, SEVERITIES } from './today-kinds.ts'
import { CHECK_RULES_MAX, KIND_REASONS, RULE_SKUS_MAX, RULE_WORDS_MAX, UNSHOWN } from './today-reasons.ts'

/** A rule's id: `cr_` and 128 random bits. */
export const CheckRuleIdSchema = z.string().regex(/^cr_[A-Za-z0-9_-]{22}$/)

/**
 * A line of a person's own words that goes into the check's text: control characters, line breaks and characters that
 * don't show are refused, so what the check reads is exactly the one line the person confirmed.
 */
const shown = (max: number) => z.string().trim().min(1).max(max).refine(s => !UNSHOWN.test(s), 'One line of plain text')
export const RuleWordsSchema = shown(RULE_WORDS_MAX)
/** At most what a card's source holds (`MorningCheckItemSchema`), which is where a rule's SKUs come from. */
const SkuSchema = shown(40)

const kind = z.enum(KIND_KEYS)
export const CheckRuleSchema = z.strictObject({ id: CheckRuleIdSchema, kind, words: z.string(), skus: z.array(z.string()), by: MemberIdSchema, at: InstantSchema })
export type CheckRule = z.infer<typeof CheckRuleSchema>

/** Route 191: the open rules, newest first. */
export const CheckRulesSchema = z.strictObject({ rules: z.array(CheckRuleSchema).max(CHECK_RULES_MAX) })

/** Route 192: a rule for a product kind names its SKUs, so it's never wider than the card it was made from; any other names none. */
export const AddCheckRuleSchema = z.strictObject({
  kind, words: RuleWordsSchema, skus: z.array(SkuSchema).max(RULE_SKUS_MAX).refine(s => new Set(s).size === s.length, 'Each SKU once'),
}).refine(r => (KIND_REASONS[r.kind].bySku === true) === r.skus.length > 0, { path: ['skus'], message: 'SKUs for a product kind, and only for one' })
export type AddCheckRule = z.infer<typeof AddCheckRuleSchema>

/** Route 192's answer. `added`: this press made it; false when the same rule was already open, so an Undo of the press leaves it alone. */
export const AddedCheckRuleSchema = z.strictObject({ rule: CheckRuleSchema, added: z.boolean() })
export type AddedCheckRule = z.infer<typeof AddedCheckRuleSchema>

/** What the shown check's rules left out (route 57 `leftOut`; `today-reasons.ts` `LeftOutCount`). */
export const LeftOutSchema = z.strictObject({ rule: CheckRuleIdSchema, kind, count: z.number().int().min(1), sev: z.enum(SEVERITIES) })
