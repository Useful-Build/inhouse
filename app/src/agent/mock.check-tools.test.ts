// The demo's switch for the tools the store check reads, asked in a chat as the product's routine_update does it. Ways it
// can fail, written first:
//  1. the ask changes nothing, or changes a tool nobody named (one already off is switched back on);
//  2. a Member's ask changes the setting, or is answered as if it did;
//  3. the steps don't name the tools the product's step rows name, so the demo answer doesn't look like the product's;
//  4. an ask that isn't about the store check, or names no tool, is taken for a switch.
import { describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { scenesReady } = await import('./mock-data')
const { CHECK_TOOLS_MEMBER, CHECK_TOOLS_STEPS, checkToolsScript } = await import('./mock-script')
const { CHECK_OFF_SETTING } = await import('../../shared/contract/settings-table')
type Agent = InstanceType<typeof MockAgent>

const CHAT = 'stuck'
let sent = 0
const key = () => `check-tools-${String(++sent).padStart(4, '0')}`

async function fresh(): Promise<Agent> {
  store.clear()
  const a = new MockAgent()
  await a.getChat(CHAT)
  return a
}

/** Sends `text` and waits for its turn to finish: its steps and its words. */
async function ask(a: Agent, text: string): Promise<{ steps: string[]; words: string[] }> {
  const events: { type: string; tool?: string; part?: { type: string; text?: string } }[] = []
  vi.useFakeTimers()
  try {
    const s = await a.send(CHAT, { clientTurnKey: key(), text, model: 'sonnet' })
    a.attach(s.runId, f => { if ('turnId' in f.event && f.event.turnId === s.turnId) events.push(f.event as (typeof events)[number]) })
    for (let t = 0; t < 8_000; t += 100) await vi.advanceTimersByTimeAsync(100)
  } finally {
    vi.useRealTimers()
  }
  expect(events.at(-1)).toMatchObject({ type: 'turn.finished', outcome: 'done' })
  return {
    steps: events.flatMap(e => (e.type === 'step' && e.tool !== undefined ? [e.tool] : [])),
    words: events.flatMap(e => (e.type === 'part' && e.part?.type === 'text' ? [e.part.text!] : [])),
  }
}
const off = (a: Agent) => a.getSnapshot().settings[CHECK_OFF_SETTING]

describe('the demo agent switches a tool for the store check', () => {
  it("an Admin's ask takes exactly the named tools out, then back in, with the product's steps; Shopify is always read", async () => {
    const a = await fresh()
    await a.setSetting(CHECK_OFF_SETTING, 'gorgias')
    const first = await ask(a, 'Stop the store check reading Stripe and Klaviyo')
    expect(first.steps).toEqual(CHECK_TOOLS_STEPS)
    expect(first.words).toEqual(['Done. From its next run the store check leaves out Stripe, Klaviyo and Gorgias and reads your other connected tools. Chats and other routines still use every tool, and Shopify is always read.'])
    expect(off(a)).toBe('stripe\nklaviyo\ngorgias')

    await ask(a, 'Have the store check read Stripe again')
    expect(off(a)).toBe('klaviyo\ngorgias')
    const all = await ask(a, 'Turn on Klaviyo and Gorgias in the store check')
    expect(all.words).toEqual(['Done. From its next run the store check reads every connected tool. Chats and other routines still use every tool, and Shopify is always read.'])
    expect(off(a)).toBeUndefined()
  })

  it("a Member's ask changes nothing, and the answer says an admin is needed", async () => {
    const a = await fresh()
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    const r = await ask(a, 'Skip ShipBob in the morning check')
    expect(r.words).toEqual([CHECK_TOOLS_MEMBER])
    expect(off(a)).toBeUndefined()
  })

  it('is not taken for a switch without the store check, a tool or a word saying which way', () => {
    const h = { demo: { scenario: 'Normal' as const }, state: { settings: {} }, setSetting: async () => {} } as unknown as Parameters<typeof checkToolsScript>[0]
    expect(checkToolsScript(h, 'Stop reading Stripe')).toBeNull()
    expect(checkToolsScript(h, 'Stop the store check reading Shopify')).toBeNull()
    expect(checkToolsScript(h, 'What does the store check read from Stripe?')).toBeNull()
    expect(checkToolsScript(h, 'Why did the store check run without Klaviyo?')).toBeNull()
    expect(checkToolsScript(h, 'Can you stop the store check reading Klaviyo?')).not.toBeNull()
    expect(checkToolsScript(h, 'Do not include Klaviyo in the store check')).not.toBeNull()
    expect(checkToolsScript(h, 'Stop the store check reading Stripe')).not.toBeNull()
  })
})

describe("the demo's status card", () => {
  it('tells an Admin what to do and a Member whom to ask, as the product does', async () => {
    const a = await fresh()
    await scenesReady
    const next = (viewAs: 'admin' | 'member') => {
      a.setDemo({ scenario: 'Store disconnected', viewAs })
      return a.read().problems.filter(p => p.id.startsWith('p_check_')).map(p => p.next)
    }
    expect(next('admin')).toEqual(['Check the Shopify connection'])
    expect(next('member')).toEqual([expect.stringMatching(/^Ask .+ to check the Shopify connection$/)])
  })
})
