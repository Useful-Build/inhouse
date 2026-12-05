// The about-inhouse house skill (Today build 2, PR 4). It answers "what can you do", so what it says has to stay true
// as the product changes. Ways it can go wrong, written first:
//  1. a connector joins the Tools catalog and the skill doesn't say it (or the skill names a tool the catalog doesn't build);
//  2. the skill lists a change Inhouse can't make, or drops one it can (the Shopify pack's operations and Slack's post);
//  3. the skill says the agent sees customer names, emails or addresses, or discounts, or the catalog copy does;
//  4. the store check's times drift from the schedule the skill states;
//  5. it names a tool or helpdesk, 3PL, email or ads product that isn't built, or a tool the agent doesn't have;
//  6. it uses an em dash, or grows past what a skill file should hold.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { INHOUSE_TOOLS } from '../server/mcp/registry.ts'
import { TOOL_CATALOG } from '../server/api/tools-catalog.ts'
import { CORE_OPERATIONS } from '../shared/packs/installed.ts'
import { ECOMMERCE_SHOPIFY } from '../shared/packs/ecommerce-shopify/pack.ts'

const text = readFileSync(new URL('../runner/image/plugin/skills/about-inhouse/SKILL.md', import.meta.url), 'utf8')
const section = (heading: string): string => {
  const m = new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(text)
  if (!m) throw new Error(`no "## ${heading}" section in the skill`)
  return m[1]!
}

/**
 * The store check's schedule (Today build 2, PR 1: migration 0900 on `routine-morning-check`): `hour` 6 every day, and
 * `more_times` 13:00 and 18:00 on the days of `more_days_mask` 31 (Monday to Friday). Written out here, as the decision
 * log's three checks a day; the skill must say exactly these.
 */
const CHECK = { daily: '6:00', weekdays: ['1:00 PM', '6:00 PM'] } as const

describe('about-inhouse: the file', () => {
  it('names itself, has a one-line description for the Skills page, and uses no em dash', () => {
    expect(text).toMatch(/^---\nname: about-inhouse\ndescription: .{20,300}\n---\n/)
    expect(text).not.toMatch(/[–—]/)
  })
  it('is small enough to load whole', () => {
    expect(text.length).toBeLessThan(5000)
  })
  it('tells the agent to answer short, not to invent store numbers, and to send pricing to the Inhouse team', () => {
    const rules = section('Rules')
    expect(rules).toContain('Never invent a store number')
    expect(rules).toContain('Pricing, plans and billing questions go to the Inhouse team')
    expect(rules).toContain('5 to 8 lines')
  })
})

describe('about-inhouse: connectors', () => {
  it('the catalog has exactly Shopify and Slack, so a new connector fails here until the skill says it', () => {
    expect(TOOL_CATALOG.map(e => e.name)).toEqual(['Shopify', 'Slack'])
  })
  it('every catalog tool is named in the skill, and the skill calls them the only built-in connectors', () => {
    for (const e of TOOL_CATALOG) expect(text, e.name).toContain(e.name)
    expect(section('Other tools')).toContain('Shopify and Slack are the only built-in connectors')
    expect(section('Other tools')).toContain('connected by the Inhouse team, by address')
  })
  it('names no helpdesk, 3PL, email or ads product, and no other connector', () => {
    for (const name of ['Gorgias', 'Zendesk', 'Freshdesk', 'Intercom', 'ShipBob', 'ShipStation', 'Klaviyo', 'Mailchimp', 'Gmail', 'Meta Ads', 'Google Ads', 'Notion', 'Stripe', 'WooCommerce', 'Amazon']) {
      expect(text, name).not.toContain(name)
    }
    expect(section('Other tools')).toContain('no built-in helpdesk, 3PL, email or ads tool')
  })
  it('the catalog copy never says Shopify reads customers or discounts, and neither does the skill', () => {
    const shopify = TOOL_CATALOG.find(e => e.key === 'shopify')!
    for (const copy of [shopify.desc, shopify.read, shopify.draft, shopify.run, ...shopify.ex]) expect(copy).not.toMatch(/customers?\b|discounts?\b|pause|variant/i)
    // Always allow applies to Slack posts (slack.channel.post has a grant default), and the skill says so.
    expect(TOOL_CATALOG.find(e => e.key === 'slack')!.run).toContain('Always allow')
    const reads = section('Shopify').split('\n').find(l => l.startsWith('- **Reads:**'))!
    expect(reads).not.toMatch(/customers?\b|discounts?\b/i)
  })
  it('says plainly that customer names, emails and addresses are never read, and never says they are', () => {
    expect(section('Shopify')).toContain('Never reads customer names, emails or addresses.')
    // The only mention of those three words is that line and the answer to who bought something.
    for (const line of text.split('\n').filter(l => /\b(?:emails?|addresses)\b/i.test(l) && !/address, when asked|by address/.test(l))) {
      expect(line, line).toMatch(/never|doesn't|stays out|contact/i)
    }
  })
})

describe('about-inhouse: what it can change', () => {
  /** Each write operation's words in the skill. A new operation fails the key check below until it has a phrase. */
  const PHRASE: Record<string, string> = {
    'shopify.order.tag_add': 'add or remove tags on orders',
    'shopify.order.tag_remove': 'add or remove tags on orders',
    'shopify.draft_order.create': 'create draft orders',
    'shopify.inventory.restock': 'add or remove stock',
    'shopify.inventory.reduce': 'add or remove stock',
    'shopify.refund.create': 'refund orders',
  }
  it("lists exactly the Shopify pack's operations (and says the lot waits for an OK)", () => {
    expect(Object.keys(PHRASE).sort()).toEqual(ECOMMERCE_SHOPIFY.operations.map(o => o.key).sort())
    const changes = section('Shopify').split('\n').find(l => l.startsWith('- **Changes, each with an OK:**'))!
    for (const phrase of new Set(Object.values(PHRASE))) expect(changes, phrase).toContain(phrase)
    expect(changes).toContain('off until the Inhouse team switches it on')
  })
  it('says Slack is read for public channels and that a post goes to a listed channel, only when on, with an OK', () => {
    expect(CORE_OPERATIONS.map(o => o.key)).toContain('slack.channel.post')
    const slack = section('Slack')
    expect(slack).toContain('messages in public channels')
    expect(slack).toContain('channels an admin listed')
    expect(slack).toContain('waits for a person')
  })
  it('says nothing changes until a person says yes', () => {
    expect(section('Approvals')).toContain('Nothing changes until a person says yes')
  })
  it('puts the controls with the right people: the Inhouse team switches kinds on and off, whoever approves can choose Always allow, admins can remove one', () => {
    const a = section('Approvals')
    expect(a).toContain('Whoever approves a card can choose Always allow for that kind of change, within the limits the Inhouse team set.')
    expect(a).toContain('Admins can remove a standing OK, and the Inhouse team switches each kind on or off.')
    expect(a).not.toMatch(/An admin can (?:give|turn)/)
    expect(section('Slack')).toContain('unless someone chose Always allow for that channel')
  })
  it("says refunds and removing stock never get Always allow (the pack's exact-only operations), and only an admin approves a refund", () => {
    expect(section('Approvals')).toContain('Refunds and removing stock always need an OK for that exact change, and only an admin can approve a refund.')
  })
})

describe('about-inhouse: the store check', () => {
  it('states the schedule exactly: 6:00 every day, plus the later two on weekdays, in the brand time zone', () => {
    const line = `${CHECK.daily} every day, plus ${CHECK.weekdays[0]} and ${CHECK.weekdays[1]} on weekdays, in the brand's time zone`
    expect(section('Setup')).toContain(`runs by default at ${line}`)
  })
  it('says an admin can change it on Routines, points at routine_list, and claims no check on connect', () => {
    expect(section('Setup')).toContain('An admin can change that on Routines; check `routine_list` for this brand\'s times.')
    expect(text).not.toMatch(/first store check/i)
  })
  it('names no other check time', () => {
    const times = text.match(/\b\d{1,2}:\d{2}(?:\s?[AP]M)?/g) ?? []
    expect([...new Set(times)].sort()).toEqual([CHECK.daily, ...CHECK.weekdays].sort())
  })
})

describe('about-inhouse: the tools it names', () => {
  it('only names tools the agent has (the one that lists routines, the one that asks the team)', () => {
    const named = [...text.matchAll(/`([a-z][a-z0-9_]*)`/g)].map(m => m[1]!)
    expect([...named].sort()).toEqual(['routine_list', 'team_request_create'])
    for (const n of named) expect(INHOUSE_TOOLS.map(t => t.name), n).toContain(n)
  })
  it('reads connected apps from the turn, never from itself', () => {
    expect(section('What is connected')).toContain('Connected apps')
    expect(section('What is connected')).toContain('the connections line')
    expect(section('What is connected')).toContain('Never claim a tool you can\'t find')
  })
})
