// The words the Skills page uses for who uses a brand skill. Ways they could be wrong, first:
//  - "Just me" on someone else's skill (the rule: "Only you" on your own, "Only <first name>" on another person's);
//  - an admin reading another person's private skill as "Only you", also when the two share a name (by the server's
//    `madeByMe`, never by name);
//  - a team skill whose maker has left saying "Off, only a's chats do.";
//  - Inhouse's built-in skills carry a sharing tag;
//  - the sharing question doesn't name the saved version, or says "Just me".
import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { mayUse, shareQuestion, sharingHelp, sharingLabel } from './skill-sharing'
import type { SkillDef } from '../agent'

const skill = (o: Partial<SkillDef> = {}): SkillDef => ({ n: 'Return reason summary', d: 'Groups returns.', icon: 'menu_book', need: 0, by: 'Priya Shah', used: '', mine: true, visibility: 'private', ...o })

describe('sharing words', () => {
  test('a private skill reads "Only you" on your own and "Only <first name>" on another person\'s', () => {
    expect(sharingLabel(skill({ madeByMe: true }))).toBe('Only you')
    expect(sharingLabel(skill({ by: 'Priya Shah, in a task', madeByMe: true }))).toBe('Only you')
    expect(sharingLabel(skill({ madeByMe: false }))).toBe('Only Priya')
    // Two Priya Shahs: the other one's skill is never "Only you" (the flag, not the name, says whose it is).
    expect(sharingLabel(skill())).toBe('Only Priya')
    expect(sharingHelp(skill())).toBe('Only Priya can use it now.')
    expect(sharingHelp(skill({ madeByMe: true }))).toBe('Only you can use it now.')
  })

  test('a team skill whose maker has left says only who uses it', () => {
    expect(sharingHelp(skill({ visibility: 'team', by: 'a former member', makerLeft: true }))).toBe("Everyone's tasks and routines use it.")
    expect(sharingHelp(skill({ visibility: 'team', madeByMe: true }))).toBe("Everyone's tasks and routines use it. To change its steps, stop sharing it first.")
    // Someone else's: stopping the share wouldn't let the reader change it, so it isn't said.
    expect(sharingHelp(skill({ visibility: 'team', madeByMe: false }))).toBe("Everyone's tasks and routines use it.")
  })

  test("only its maker is offered a private skill to use; a team skill and Inhouse's are anyone's", () => {
    expect(mayUse(skill({ madeByMe: true }))).toBe(true)
    expect(mayUse(skill({ madeByMe: false, canChange: true }))).toBe(false)
    expect(mayUse(skill())).toBe(false)
    expect(mayUse(skill({ visibility: 'team', madeByMe: false }))).toBe(true)
    expect(mayUse(skill({ mine: undefined, visibility: undefined, by: 'Inhouse' }))).toBe(true)
  })

  test('someone who may stop sharing another person\'s skill is told only its maker keeps it', () => {
    expect(sharingHelp(skill({ visibility: 'team', canChange: true }))).toBe("Everyone's tasks and routines use it. Turn this off and only Priya can use it.")
    expect(sharingHelp(skill({ visibility: 'team', canChange: true, madeByMe: true }))).not.toContain('Turn this off')
    expect(sharingHelp(skill({ visibility: 'team', canChange: true, by: 'a former member', makerLeft: true }))).toBe("Everyone's tasks and routines use it.")
  })

  test('a team skill reads "Whole team" for everyone; Inhouse\'s built-in skills have none', () => {
    expect(sharingLabel(skill({ visibility: 'team' }))).toBe('Whole team')
    expect(sharingLabel(skill({ mine: undefined, visibility: undefined, by: 'Inhouse' }))).toBeNull()
    expect(sharingHelp(skill({ mine: undefined, visibility: undefined, by: 'Inhouse' }))).toBeNull()
  })

  test('never "Just me", and no em dash, in any label, help or question, for anyone', () => {
    const name = fc.stringMatching(/^[A-Z][a-z]{1,8}( [A-Z][a-z]{1,8})?$/)
    fc.assert(fc.property(name, fc.boolean(), fc.boolean(), fc.constantFrom<'private' | 'team'>('private', 'team'), (maker, madeByMe, makerLeft, visibility) => {
      const s = skill({ by: maker, visibility, madeByMe, makerLeft })
      const q = shareQuestion('today at 10:42 AM', sharingLabel(skill({ by: maker, madeByMe })))
      for (const text of [sharingLabel(s), sharingHelp(s), q.title, q.text, q.action]) {
        expect(text).not.toMatch(/just me/i)
        expect(text).not.toContain('—')
      }
      // Another person's private skill names its maker by first name; the viewer's own says "you".
      if (visibility === 'private') expect(sharingLabel(s)).toBe(madeByMe ? 'Only you' : `Only ${maker.split(' ')[0]}`)
      if (visibility === 'team' && makerLeft) expect(sharingHelp(s)).not.toContain('To change its steps')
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
