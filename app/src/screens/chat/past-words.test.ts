// A finished step's words. Ways it can fail: a new step label has no past and reads as still going, or a tool's own words
// are changed.
import { describe, expect, test } from 'vitest'
import { CONNECTOR_NAMES, stepLabel } from '../../../shared/step-label'
import { TEAM_RULE_LABEL } from '../../../shared/step-later'
import { FILE_IMAGES_LABEL, GENERIC_LABEL, MCP_LABELS, SCRIPT_LABEL, STEP_LABELS } from '../../../shared/step-words'
import { pastWords } from './past-words'

describe('pastWords', () => {
  test('every label the server can send has a past', () => {
    const connector = [...CONNECTOR_NAMES.keys()][0]!
    const labels = [...Object.values(STEP_LABELS), ...Object.values(MCP_LABELS), SCRIPT_LABEL, GENERIC_LABEL, TEAM_RULE_LABEL, FILE_IMAGES_LABEL, stepLabel(`mcp__apps__${connector}_x_list`), stepLabel(`mcp__actions__${connector}_x_add`)]
    for (const l of labels) expect(pastWords(l), l).not.toMatch(/^\w+ing\b/)
  })
  test.each([
    ['Looking at your Shopify', 'Looked at your Shopify'], ['Working it out', 'Worked it out'], ['Getting a change ready in Stripe', 'Got a change ready in Stripe'],
    ['Checking what it remembers', 'Checked what it remembers'], ['Using Notion', 'Used Notion'], ['Thinking', 'Thought'], ['Proposing a team rule', 'Proposed a team rule'], ['Making images for your file', 'Made images for your file'],
    ['Wrote the answer', 'Wrote the answer'], ['orders, stock', 'orders, stock'], ['', ''],
  ])('%s: %s', (words, past) => {
    expect(pastWords(words)).toBe(past)
  })
})
