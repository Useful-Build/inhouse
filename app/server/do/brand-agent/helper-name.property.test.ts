// A helper's name is the main agent's own words, shown in the chat's helper rows (map-events.ts `helperName`). Ways it
// can fail, written down first:
//  1. a name the chat event's schema refuses (over its cap, empty), so the browser skips the helper's start;
//  2. a control or format character (a bidi mark, a zero-width space, a line break) reaches the row;
//  3. a cut splits a surrogate pair, or a name that fits is changed beyond its spaces;
//  4. cleaning twice gives something else than cleaning once.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { HELPER_NAME_MAX_CHARS, ChatEventSchema } from '../../../shared/contract/runs.ts'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { helperName } from './map-events.ts'

const TURN = 't_Aaaaaaaaaaaaaaaaaaaaaa'
/** A surrogate half without its pair. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
/** Words with the characters that matter here mixed in: spaces, line breaks, bidi and zero-width marks, emoji. */
const words = fc.array(fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 12 }),
  fc.constantFrom(' ', '\t', '\n', '\u2028', '\u202e', '\u200b', '\u0000', '\u{1F642}', '\u00e9', '<b>'),
), { maxLength: 40 }).map(xs => xs.join(''))

test.prop([fc.oneof(words, fc.string({ unit: 'binary', maxLength: 200 }))], { numRuns: runs('default') })(
  'a helper name is null or a clean name the chat event takes, and cleaning it again keeps it',
  (description) => {
    const name = helperName(description)
    if (name === null) return
    // 1: the event's own schema takes it.
    expect(ChatEventSchema.safeParse({ type: 'helper.started', turnId: TURN, helperId: 'toolu_1', name, work: 'reading' }).success).toBe(true)
    expect(name.length).toBeLessThanOrEqual(HELPER_NAME_MAX_CHARS)
    // 2: no control, format or line separator character, no space at its ends and no run of spaces.
    expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)).toBe(false)
    expect(name).toBe(name.trim())
    expect(/\s\s/.test(name)).toBe(false)
    // 3: whole code points: a pair the input had stays whole.
    if (!LONE.test(description)) expect(LONE.test(name)).toBe(false)
    // A name that fits is the words with their spaces made one; a longer one is their start, then "…".
    const spaced = description.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()
    if (spaced.length <= HELPER_NAME_MAX_CHARS) expect(name).toBe(spaced)
    else {
      expect(name.endsWith('…')).toBe(true)
      expect(spaced.startsWith(name.slice(0, -1))).toBe(true)
    }
    // 4.
    expect(helperName(name)).toBe(name)
  },
)
