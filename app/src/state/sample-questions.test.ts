// The sample questions (Today redesign, build 1). Ways they could break, written first:
//  - a brand with no store sees store questions, or no-store questions show once Shopify is connected;
//  - the set changes on a refresh (random), or doesn't turn from one day to the next;
//  - a topic with a card on Today today is asked about again under it;
//  - Slack, a helpdesk or a 3PL changes the set in a way the table doesn't say (only Slack adds a question);
//  - three cards ask about the same thing, or one question shows twice.
import { describe, expect, test } from 'vitest'
import { fc, test as prop } from '@fast-check/vitest'
import { LEADS, STARTERS } from '../../shared/picks'
import { dayIndexOf, FIGURE_QUESTIONS, NO_TOOLS, sampleQuestions, SHOPIFY_POOL, SLACK_QUESTION, WEEKLY_ROUTINE, type FindingArea } from './sample-questions'

const OTHER_TOOLS = ['slack', 'gorgias', 'shipbob', 'klaviyo', 'xero', 'meta-ads'] as const
const day = fc.integer({ min: 0, max: 40_000 })
const areas = fc.subarray<FindingArea>(['Orders', 'Stock', 'Money'])

describe('which set shows', () => {
  prop.prop([fc.subarray([...OTHER_TOOLS]), day])('no Shopify: the no-tools set and no routine, whatever else is connected', (tools, dayIndex) => {
    expect(sampleQuestions({ tools, dayIndex })).toEqual({ questions: [...NO_TOOLS], routine: null })
  })

  prop.prop([day, areas])('Shopify: three different questions from its pool, and the weekly routine', (dayIndex, findingAreas) => {
    const set = sampleQuestions({ tools: ['shopify'], dayIndex, findingAreas })
    expect(set.questions).toHaveLength(3)
    expect(new Set(set.questions.map(q => q.text)).size).toBe(3)
    for (const q of set.questions) expect(SHOPIFY_POOL).toContain(q)
    expect(set.routine).toBe(WEEKLY_ROUTINE)
  })

  prop.prop([day, areas])('with Slack, its question takes the last place and the first two stay', (dayIndex, findingAreas) => {
    const alone = sampleQuestions({ tools: ['shopify'], dayIndex, findingAreas })
    const both = sampleQuestions({ tools: ['shopify', 'slack'], dayIndex, findingAreas })
    expect(both.questions.slice(0, 2)).toEqual(alone.questions.slice(0, 2))
    expect(both.questions[2]).toBe(SLACK_QUESTION)
  })

  prop.prop([day, fc.subarray(['gorgias', 'shipbob', 'klaviyo'])])('a helpdesk or a 3PL adds nothing until its reads are verified', (dayIndex, extra) => {
    expect(sampleQuestions({ tools: ['shopify', ...extra], dayIndex })).toEqual(sampleQuestions({ tools: ['shopify'], dayIndex }))
  })
})

describe('turning by date', () => {
  prop.prop([day])('the same date gives the same set (never random)', dayIndex => {
    expect(sampleQuestions({ tools: ['shopify'], dayIndex })).toEqual(sampleQuestions({ tools: ['shopify'], dayIndex }))
  })

  prop.prop([day])('the next day moves one along the pool, and the pool comes round again', dayIndex => {
    const today = sampleQuestions({ tools: ['shopify'], dayIndex }).questions
    const tomorrow = sampleQuestions({ tools: ['shopify'], dayIndex: dayIndex + 1 }).questions
    expect(tomorrow.slice(0, 2)).toEqual(today.slice(1))
    expect(sampleQuestions({ tools: ['shopify'], dayIndex: dayIndex + SHOPIFY_POOL.length }).questions).toEqual(today)
  })

  prop.prop([day])('any day with no cards asks about three different things', dayIndex => {
    const labels = sampleQuestions({ tools: ['shopify'], dayIndex }).questions.map(q => q.area)
    expect(new Set(labels).size).toBe(3)
  })

  test('day zero is the default set: sales, stock and orders waiting', () => {
    expect(sampleQuestions({ tools: ['shopify'], dayIndex: 0 }).questions).toEqual(SHOPIFY_POOL.slice(0, 3))
  })

  test('a day that is not a whole number stops loudly', () => {
    expect(() => sampleQuestions({ tools: ['shopify'], dayIndex: 1.5 })).toThrow('whole number')
    expect(() => sampleQuestions({ tools: [], dayIndex: Number.NaN })).toThrow('whole number')
  })

  prop.prop([fc.date({ min: new Date(Date.UTC(1990, 0, 1)), max: new Date(Date.UTC(2090, 0, 1)), noInvalidDate: true })])('dayIndexOf counts one a day, across months and years', at => {
    const c = { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() }
    const next = new Date(Date.UTC(c.year, c.month - 1, c.day + 1))
    expect(dayIndexOf({ year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() })).toBe(dayIndexOf(c) + 1)
  })
})

describe("a topic with a card today", () => {
  prop.prop([day, fc.constantFrom<FindingArea>('Orders', 'Stock', 'Money')])('is left out', (dayIndex, area) => {
    const set = sampleQuestions({ tools: ['shopify'], dayIndex, findingAreas: [area] })
    expect(set.questions.map(q => q.area)).not.toContain(area)
  })

  prop.prop([day])('every topic with a card: the full pool as it is, rather than no questions', dayIndex => {
    const all = sampleQuestions({ tools: ['shopify'], dayIndex, findingAreas: ['Orders', 'Stock', 'Money'] })
    expect(all).toEqual(sampleQuestions({ tools: ['shopify'], dayIndex }))
  })
})

test("the quiet day's figures ask the pool's own questions", () => {
  const texts = SHOPIFY_POOL.map(q => q.text)
  for (const q of Object.values(FIGURE_QUESTIONS)) expect(texts).toContain(q)
})

/** The days a question's own words ask for ("the last six months"), 0 when it names no window. */
const DAYS = { day: 1, week: 7, month: 30.4, quarter: 91, year: 365 }
const COUNTS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
function daysAsked(text: string): number {
  const windows = [...text.toLowerCase().matchAll(/\b(?:(\d+|[a-z]+) )?(day|week|month|quarter|year)s?\b/g)]
  return Math.max(0, ...windows.map(([, n, unit]) => (Number(n) || COUNTS.indexOf(n ?? '') + 1 || 1) * DAYS[unit as keyof typeof DAYS]))
}

test('no store question asks for more than the 60 days of orders the connection can read', () => {
  expect(daysAsked('over the last six months')).toBeGreaterThan(60)
  for (const text of [...SHOPIFY_POOL.map(q => q.text), WEEKLY_ROUTINE]) expect(daysAsked(text), text).toBeLessThanOrEqual(60)
  const picks = [...Object.values(LEADS).filter(l => l.tool === 'shopify').map(l => l.plain), ...STARTERS.shopify.map(q => q.question)]
  for (const text of picks) expect(daysAsked(text), text).toBeLessThanOrEqual(60)
})
