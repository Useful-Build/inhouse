// A connected tool's call in plain words. Ways it could break, written first: the line still carries the tool's id
// (underscores, the slug twice); a call whose name says it only reads isn't marked, or a write is; a name that only
// repeats the connection leaves an empty phrase ("in Gorgias").
import { describe, expect, test } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs } from './testing/prop-runs.ts'
import { plainToolCall } from './plain-tool-call.ts'

const GORGIAS = { slug: 'gorgias', label: 'Gorgias' }

describe('plainToolCall', () => {
  test.each([
    ['add_internal_note', GORGIAS, 'Add internal note in Gorgias', false],
    ['gorgias_add_internal_note', GORGIAS, 'Add internal note in Gorgias', false],
    ['addInternalNote', GORGIAS, 'Add internal note in Gorgias', false],
    ['linear_whoami', { slug: 'linear', label: 'Linear' }, 'Whoami in Linear', true],
    ['list_customers', { slug: 'stripe', label: 'Stripe' }, 'List customers in Stripe', true],
    ['retrieve-balance', { slug: 'stripe', label: 'Stripe' }, 'Retrieve balance in Stripe', true],
    ['notes_desk_notes_write', { slug: 'notes', label: 'Notes desk' }, 'Write in Notes desk', false],
    ['gorgias', GORGIAS, 'Use Gorgias', false],
    ['create_issue', { slug: 'linear', label: 'Linear' }, 'Create issue in Linear', false],
  ])('%s reads as "%s"', (tool, connection, title, reads) => {
    expect(plainToolCall(tool, connection)).toEqual({ title, reads })
  })

  const word = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/).filter(w => w !== 'gorgias')
  fcTest.prop([fc.array(word, { minLength: 1, maxLength: 5 }), fc.constantFrom('_', '-', '.')], { numRuns: runs('default') })(
    'the line never carries the separators of the id, and ends with the connection it names once',
    (words, sep) => {
      const { title } = plainToolCall(['gorgias', ...words].join(sep), GORGIAS)
      expect(title).not.toMatch(/[_.]|\w-\w/)
      expect(title.endsWith('Gorgias')).toBe(true)
      expect(title.match(/\bgorgias\b/gi)?.length).toBe(1)
    },
  )
})
