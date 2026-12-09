import { describe, expect, test } from 'vitest'
import { cardText } from './card-text'

describe('a file card\'s preview text', () => {
  test('a Markdown note\'s headings read as plain words; its other lines and every other file stay as written', () => {
    expect(cardText('MD', '# Friday email\n\nSubject: #1 pick\n## Notes\n###### Six\n#hashtag')).toBe('Friday email\n\nSubject: #1 pick\nNotes\nSix\n#hashtag')
    expect(cardText('PY', '# a comment\nx = 1')).toBe('# a comment\nx = 1')
  })
})
