// @vitest-environment jsdom
// The card of a call that spends, rendered. Ways it could break, written first: the raw ref is what the person reads
// first, or can't be read at all; a price stays on screen past its time; "Always allow" shows; the review sentence takes
// the place of what matters; a tool that only spends (no picture) loses its inputs.
import { TooltipProvider } from '@/components/ui/tooltip'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'

const fake = vi.hoisted(() => ({ tools: vi.fn(), answerAction: vi.fn() }))
vi.mock('../../agent', () => ({
  agent: { action: vi.fn(), answerAction: fake.answerAction, connections: { tools: fake.tools }, onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'admin' }) },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: () => void; dismissToast: () => void }) => unknown) => pick({ showToast: () => undefined, dismissToast: () => undefined }) }))
const { AskCard } = await import('./AskCard')
const { approveForLevel } = await import('./allow-tool')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NOW = 1_800_000_000_000
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const REF = 'quote:sampleQuoteRef00000001'
const card = (spend: ActionCard['spend'], o: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'exact', state: 'waiting', guardrail: 'unreviewed', title: 'Generate 1 image in Higgsfield', lines: [`params.ref: "${REF}"`],
  tool: { accountId: 'mcp:higgsfield', label: 'Higgsfield' }, records: 1, reachesCustomer: false, reversible: false, chatId: null, askedBy: 'm_A', askedAt: instant(NOW), serverNow: instant(NOW),
  can: { allowOnce: false, alwaysAllow: false, approve: true, deny: true, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'person', spend, ...o,
})
const MUG = { makes: 'image' as const, what: 'A plain red ceramic mug on a white table', model: 'Z Image, 1:1', count: 1 }
const price = (leftMs: number) => ({ credits: 0.15, balance: 1.73, after: 1.58, until: instant(NOW + leftMs) })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  // This browser's clock is hours off the server's: the price's time must not care.
  vi.setSystemTime(NOW + 3 * 60 * 60_000)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
const show = async (c: ActionCard) => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { actionId: c.id, initial: c })))) }
const title = () => host.querySelector('h3')!.textContent
const rows = () => [...host.querySelectorAll('[data-spend-row]')].map(r => r.getAttribute('data-spend-row'))
const answers = () => [...host.querySelectorAll('[data-card-answer]')].map(b => b.textContent)
const caption = () => host.querySelector('[data-card-caption]')!.textContent

describe('a spend\'s card', () => {
  test('leads with the price, says what is made, and offers Approve and No only; the ref waits behind Show more', async () => {
    await show(card({ ...MUG, price: price(600_000) }))
    expect(title()).toBe('Generate 1 image for 0.15 credits')
    expect(rows()).toEqual(['What', 'Model', 'Balance'])
    expect(answers()).toEqual(['Approve', 'Change something', 'No'])
    expect(caption()).toBe('Spends 0.15 Higgsfield credits now. Every spend asks first.')
    expect(host.textContent).not.toContain(REF)
    expect(host.querySelector('[data-card-unreviewed]')).toBeNull()
    const more = host.querySelector<HTMLButtonElement>('[data-card-more] button')!
    expect(host.querySelector('[data-card-more]')!.textContent).toBe('1 inputShow more')
    vi.useRealTimers()
    await act(async () => { more.click() })
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain(REF), { timeout: 10_000 })
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("These details are from Higgsfield's quote for this call.")
  })

  test('drops the price the moment its time is up, with no read of the card', async () => {
    await show(card({ ...MUG, price: price(30_000) }))
    await act(async () => { vi.advanceTimersByTime(29_000) })
    expect(title()).toBe('Generate 1 image for 0.15 credits')
    await act(async () => { vi.advanceTimersByTime(1_000) })
    expect(title()).toBe('Generate 1 image in Higgsfield')
    expect(rows()).toEqual(['What', 'Model', 'Price'])
    expect(host.querySelector('[data-spend-row="Price"]')!.textContent).toContain("Higgsfield's quote is out of date")
    expect(caption()).toBe("This spends credits. Ask for the price first if you're not sure.")
  })

  test('approved after its price ran out: the old price never comes back while the answer is out', async () => {
    fake.answerAction.mockReturnValueOnce(new Promise(() => undefined))
    await show(card({ ...MUG, price: price(30_000) }))
    await act(async () => { vi.advanceTimersByTime(30_000) })
    expect(title()).toBe('Generate 1 image in Higgsfield')
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')].find(b => b.textContent === 'Approve')!.click() })
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
    expect(title()).toBe('Generate 1 image in Higgsfield')
    expect(host.textContent).not.toContain('0.15')
    fake.answerAction.mockReset()
  })

  test('a tool that makes something else keeps its inputs in view, with the missing price said', async () => {
    await show(card({ makes: 'other' }, { title: 'Upscale image in Higgsfield', lines: ['image: "mug.png"', 'scale: 2'] }))
    expect(title()).toBe('Upscale image in Higgsfield')
    expect(rows()).toEqual(['Price'])
    expect(host.querySelectorAll('[data-arg]')).toHaveLength(2)
  })

  test('one that moves real money keeps its inputs in view and says so, with no word of credits or a price', async () => {
    await show(card(undefined, { movesMoney: true, title: 'Send money in Stripe', tool: { accountId: 'mcp:stripe', label: 'Stripe' }, lines: ['amount: 5000', 'currency: "usd"'] }))
    expect(answers()).toEqual(['Approve', 'Change something', 'No'])
    expect(caption()).toBe('This tool can move real money, so it always asks first.')
    expect(host.querySelectorAll('[data-arg]')).toHaveLength(2)
    expect(rows()).toEqual([])
    expect(host.querySelector('[data-card-unreviewed]')).toBeNull()
    expect(host.textContent).not.toMatch(/credit|price/i)
  })

  test('one the service bills for running says so, and never that it moves money', async () => {
    await show(card(undefined, { movesMoney: true, billedToRun: true, title: 'Analytics in Stripe', tool: { accountId: 'mcp:stripe', label: 'Stripe' }, lines: ['query: "SELECT 1"'] }))
    expect(caption()).toBe('This tool can cost money each time it runs, so it always asks first.')
    expect(host.textContent).not.toMatch(/credit|move|no amount/i)
  })

  test("a Stripe refund reads as one: its title, the money, and no wrapper before a name", async () => {
    const lines = ['stripe_api_operation_id: "PostRefunds"', 'parameters.payment_intent: "pi_1"', 'parameters.amount: "$1.00 if the charge is in USD (sent as 100)"', 'parameters.metadata.order: "1042"']
    await show(card(undefined, { movesMoney: true, reviewed: true, title: 'Refund in Stripe', tool: { accountId: 'mcp:stripe', label: 'Stripe' }, lines }))
    expect(title()).toBe('Refund in Stripe')
    expect([...host.querySelectorAll('[data-arg]')].map(r => r.textContent)).toEqual(['Amount$1.00 if the charge is in USD (sent as 100)', 'Stripe api operation idPostRefunds', 'Payment intentpi_1', 'Metadata order"1042"'])
    expect(caption()).toBe('This tool can move real money, so it always asks first.')
  })

  test('a payment keeps its amount in view when the card leads with a sentence or carries several inputs', async () => {
    const lines = [...Array.from({ length: 8 }, (_, i) => `field_${i}: "x"`), 'amount: 5000']
    await show(card(undefined, { movesMoney: true, title: 'Send money in Stripe', says: 'Send money in Stripe to acct_2.', tool: { accountId: 'mcp:stripe', label: 'Stripe' }, lines }))
    expect(host.querySelector('[data-card-says]')).not.toBeNull()
    expect(host.querySelectorAll('[data-arg]')).toHaveLength(9)
    expect(host.querySelector('[data-arg]')!.textContent).toBe('Amount5000')
    expect(host.querySelector('[data-card-more]')).toBeNull()
  })

  test('a payment names its nested inputs in full, and past 40 says how many more wait in the panel', async () => {
    const lines = [...Array.from({ length: 41 }, (_, i) => `field_${i}: "x"`), 'transfer.to.account: "acct_2"', 'transfer.amount.value: 5000']
    const c = card(undefined, { movesMoney: true, title: 'Send money in Stripe', tool: { accountId: 'mcp:stripe', label: 'Stripe' }, lines })
    await show(c)
    expect(host.querySelectorAll('[data-arg]')).toHaveLength(40)
    expect(host.querySelector('[data-arg]')!.textContent).toBe('Transfer amount value5000')
    expect(host.querySelector('[data-card-more]')!.textContent).toBe('and 3 moreShow 3 more')
  })
})

describe('a tool nobody has reviewed, which may move money', () => {
  const REST = 'It goes out now. The rest of what it sends is behind Show more.'
  const refund = (o: Partial<ActionCard> = {}) => card(undefined, { title: 'Refund order in Acme', tool: { accountId: 'mcp:acme', label: 'Acme' }, lines: ['order_id: 1001', 'reason: "late"', 'note: "x"', 'amount: 500'], ...o })
  const args = () => [...host.querySelectorAll('[data-arg]')].map(a => a.textContent)
  const FIELDS = Array.from({ length: 6 }, (_, i) => `field_${i + 1}: "x"`)

  test('how much comes first and is never one of the inputs behind Show more', async () => {
    await show(refund({ lines: ['order_id: 1001', 'reason: "late"', 'note: "x"', ...FIELDS, 'amount: 500'] }))
    expect(args()).toEqual(['Amount500', 'Order id1001', 'Reasonlate', 'Notex', 'Field 1x', 'Field 2x', 'Field 3x', 'Field 4x'])
    expect(host.querySelector('[data-card-more]')!.textContent).toBe('and 2 moreShow 2 more')
    expect(caption()).toBe(REST)
  })

  test('Approve says "exactly as shown" only where every input is: in the panel, and on a card with none hidden', async () => {
    await show(refund({ title: 'Close ticket in Acme', lines: ['ticket_id: 4821', 'status: "solved"', 'note: "x"', ...FIELDS] }))
    expect(caption()).toBe(REST)
    vi.useRealTimers()
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-card-more] button')!.click() })
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"] [data-card-caption]')?.textContent).toBe('It goes out now, exactly as shown.'), { timeout: 10_000 })
    // Another card, drawn fresh.
    act(() => root.unmount())
    root = createRoot(host)
    await show(refund({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', lines: ['order_id: 1001'] }))
    expect(host.querySelector('[data-card-caption]')!.textContent).toBe("It goes out now. This card only shows an id, so ask what it's for if you're not sure.")
  })

  test('a value folded behind Show all is said under Approve until it is opened', async () => {
    await show(refund({ title: 'Send email in Acme', lines: ['subject: "Hi"', `body: ${JSON.stringify('long '.repeat(200))}`] }))
    expect(host.querySelector('[data-card-more]')).toBeNull()
    expect(caption()).toBe('It goes out now. Press Show all to see the rest.')
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-arg-show-all]')!.click() })
    expect(caption()).toBe('It goes out now, exactly as shown.')
  })

  test('the panel says "exactly as shown" only once its long list, and every long value in it, is open', async () => {
    await show(refund({ lines: [`note: ${JSON.stringify('long '.repeat(200))}`, ...Array.from({ length: 45 }, (_, i) => `field_${i}: "x"`)] }))
    vi.useRealTimers()
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-card-more] button')!.click() })
    const panel = () => document.querySelector('[role="dialog"]')!
    const said = () => panel().querySelector('[data-card-caption]')?.textContent
    await vi.waitFor(() => expect(said()).toBe('It goes out now. Press Show all to see the rest.'), { timeout: 10_000 })
    await act(async () => { panel().querySelector<HTMLButtonElement>('[data-args-show-all]')!.click() })
    expect(said()).toBe('It goes out now. Press Show all to see the rest.')
    await act(async () => { panel().querySelector<HTMLButtonElement>('[data-arg-show-all]')!.click() })
    expect(said()).toBe('It goes out now, exactly as shown.')
  })
})

test('a card from before that still offers "Always allow this tool" approves nothing once the tool is known to spend', async () => {
  const levelTool = { name: 'generate_image', defHash: 'c'.repeat(64) }
  fake.tools.mockResolvedValue({ generation: 1, rev: 1, tools: [{ ...levelTool, mode: 'ask', hidden: null, class: 'write', spends: true }] })
  await expect(approveForLevel(card(undefined, { levelTool }))).rejects.toThrow()
  expect(fake.answerAction).not.toHaveBeenCalled()
})
