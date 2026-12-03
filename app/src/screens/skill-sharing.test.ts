// The words the Skills page uses for who uses a brand skill (Stage 2 A1, mockup 1B). Ways they could be wrong, first:
//  - "Just me" on someone else's skill (Wasim's rule: "Only you" on your own, "Only <first name>" on another person's);
//  - an admin reading another person's private skill as "Only you";
//  - the Inhouse team's skills carry a sharing tag;
//  - the sharing question doesn't name the saved version, or says "Just me".
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { shareQuestion, sharingHelp, sharingLabel } from './skill-sharing'
import type { SkillDef } from '../agent'

const skill = (o: Partial<SkillDef> = {}): SkillDef => ({ n: 'Return reason summary', d: 'Groups returns.', icon: 'menu_book', need: 0, by: 'Priya Shah', used: '', mine: true, visibility: 'private', ...o })

describe('sharing words', () => {
  test('a private skill reads "Only you" on your own and "Only <first name>" on another person\'s', () => {
    expect(sharingLabel(skill(), 'Priya Shah')).toBe('Only you')
    expect(sharingLabel(skill({ by: 'Priya Shah, in a chat' }), 'Priya Shah')).toBe('Only you')
    expect(sharingLabel(skill(), 'Sam Mercer')).toBe('Only Priya')
  })

  test('a team skill reads "Whole team" for everyone; the Inhouse team\'s skills have none', () => {
    expect(sharingLabel(skill({ visibility: 'team' }), 'Sam Mercer')).toBe('Whole team')
    expect(sharingLabel(skill({ mine: undefined, visibility: undefined, by: 'Inhouse team' }), 'Sam Mercer')).toBeNull()
    expect(sharingHelp(skill({ mine: undefined, visibility: undefined, by: 'Inhouse team' }), 'Sam Mercer')).toBeNull()
  })

  test('never "Just me", and no em dash, in any label, help or question, for anyone', () => {
    const name = fc.stringMatching(/^[A-Z][a-z]{1,8}( [A-Z][a-z]{1,8})?$/)
    fc.assert(fc.property(name, name, fc.constantFrom<'private' | 'team'>('private', 'team'), (maker, viewer, visibility) => {
      const s = skill({ by: maker, visibility })
      const q = shareQuestion('today at 10:42 AM', sharingLabel(skill({ by: maker }), viewer))
      for (const text of [sharingLabel(s, viewer), sharingHelp(s, viewer), q.title, q.text, q.action]) {
        expect(text).not.toMatch(/just me/i)
        expect(text).not.toContain('—')
      }
      // Another person's private skill names its maker by first name; the viewer's own says "you".
      if (visibility === 'private') expect(sharingLabel(s, viewer)).toBe(maker === viewer ? 'Only you' : `Only ${maker.split(' ')[0]}`)
    }))
  })

  test('the sharing question names the saved version and how to take it back', () => {
    const q = shareQuestion('today at 10:42 AM', 'Only you')
    expect(q.title).toBe('Share with the whole team?')
    expect(q.text).toContain('as saved today at 10:42 AM')
    expect(q.text).toContain('Only you')
    expect(q.action).toBe('Share with team')
    expect(shareQuestion(null, null).text).not.toContain('as saved')
  })
})
