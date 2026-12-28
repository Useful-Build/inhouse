import { expect, test } from 'vitest'
import { underTitle } from './skill-doc'

test('the title a document opens with goes, and nothing else does', () => {
  expect(underTitle('# Reorder check\n\n## When to use\nDaily.')).toBe('\n\n## When to use\nDaily.')
  expect(underTitle('\n#  Reorder check  ')).toBe('')
  // A smaller heading goes only when it says the card's title again.
  expect(underTitle('## Supplier terms \nNet 30.', 'Supplier terms')).toBe('\nNet 30.')
  expect(underTitle('## When to use\nDaily.', 'Supplier terms')).toBe('## When to use\nDaily.')
  expect(underTitle('Text first.\n# Later')).toBe('Text first.\n# Later')
  expect(underTitle('#hashtag')).toBe('#hashtag')
})
test('comments before the title stay, and one that never closes is left as it is', () => {
  expect(underTitle('<!-- MIT -->\n<!-- by Sam -->\n\n# Weekly report\nText')).toBe('<!-- MIT -->\n<!-- by Sam -->\nText')
  expect(underTitle('<!-- MIT\n# Weekly report')).toBe('<!-- MIT\n# Weekly report')
})
test('a document of nothing but comments is read once, however many there are', () => {
  const many = '<!---->'.repeat(20_000)
  expect(underTitle(many)).toBe(many)
  expect(underTitle(`${many}# Title\nText`)).toBe(`${many}\nText`)
})
