// @vitest-environment jsdom
// Approvals' questions and actions, and the permissions screens, rendered against a fake client. Ways
// they could break, written first:
//  - the demo (empty lists) shows a heading, an empty state or anything else on Approvals or Activity;
//  - a question's answer isn't the option's text, or someone else's answer, an expiry or a lost delivery says nothing
//    (and the lost delivery can't be sent again);
//  - Remove shows on a permission whose `can.remove` is false, removes without asking, or sends another rev;
//  - Activity offers "Stop allowing this" with no permission behind it, or removes one that doesn't cover the action;
//  - a failed read says nothing, or Activity's reads fail without a word in the console;
//  - an admin's view of a member's card is listed as the admin's own, or speaks as if it were ("You said no");
//  - "Stop allowing this" on a member's action offers another member's permission on the same account;
//  - a read before `me()` is in, and so a refusal banner, on any of these screens;
//  - a member's admins card that this admin may answer is filed under "Waiting on your team" (as if it
//    weren't theirs to act on), or doesn't say who asked; a batch answered here leaves the items that joined meanwhile
//    unseen (the list isn't read again), or the read drops the answered card from the page;
//  - a person whose only card is their own, with nothing they can press, sees a blank page (no section, no empty state).
import { createElement, Fragment } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard, Permission, Question } from '../../agent/types'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({
  actions: vi.fn(), questions: vi.fn(), answerQuestion: vi.fn(), permissions: vi.fn(), removePermission: vi.fn(), answerAction: vi.fn(),
  toasts: [] as string[], opened: [] as string[], settings: [] as string[], approvals: new Set<() => void>(),
  /** The pages listening for a stale list (`agent.onChanged`), with the lists each asked about. */
  changed: new Set<{ lists: readonly string[]; l: () => void }>(),
}))
vi.mock('../../agent', () => ({
  agent: {
    actions: fake.actions, questions: fake.questions, answerQuestion: fake.answerQuestion, permissions: fake.permissions, removePermission: fake.removePermission,
    action: vi.fn(), answerAction: fake.answerAction, resolveAction: vi.fn(), onActionUpdated: () => () => undefined, onQuestionUpdated: () => () => undefined, onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    onChanged: (lists: readonly string[], l: () => void) => { const e = { lists, l }; fake.changed.add(e); return () => { fake.changed.delete(e) } },
    me: () => ({ memberId: 'm_Admin' }),
  },
}))
const badge = vi.hoisted(() => ({ reads: 0, count: 0, brandPerson: true }))
vi.mock('../../shell/asks-count', async real => {
  const { countAsks } = await real<typeof import('../../shell/asks-count')>()
  return { readAsks: async () => { badge.reads++ }, useBrandPerson: () => badge.brandPerson, publishAsks: (...lists: Parameters<typeof countAsks>) => { badge.count = countAsks(...lists) } }
})
vi.mock('../../state/store', () => {
  const ui = {
    phone: false, go: () => undefined, showToast: (t: string) => { fake.toasts.push(t) }, openChat: (id: string) => { fake.opened.push(id) }, openSettings: (t: string) => { fake.settings.push(t) },
  }
  return { useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] }, people: { members: [{ id: 'm_Dana', name: 'Dana Kim' }] }, meta: { currentUser: { id: 'm_Admin', name: 'Invented Admin' } } }), useAgentState: () => ({ settings: {} }),
    useUi: (pick: (s: typeof ui) => unknown) => pick(ui),
    useCtx: () => ({ data: { people: { members: [{ id: 'm_Dana', name: 'Dana Kim' }] }, chat: { chats: [{ id: 'c_EEEEEEEEEEEEEEEEEEEEEE', title: 'Reorder the boxes' }] } }, agent: { chatTitles: {} } }),
  }
})

// The app's clock is set by the agent's entry, which this test fakes: set it here.
const { setNow } = await import('../../state/display')
setNow(() => 5000)
const { Board } = await import('./Board')
const { useAgentAsks } = await import('./use-agent-asks')
/** Approvals as the product has it: no drafts. */
const AgentAsks = () => createElement(Board, { asks: useAgentAsks() })
const { Permissions } = await import('../settings/Permissions')
const { useActivityActions } = await import('../activity/ActionRows')
/** Activity's actions as the page lists them: their rows in a list, and what goes around them. */
function ActionRows({ needle }: { needle: string }) {
  const a = useActivityActions(needle)
  return createElement(Fragment, null, a.rows !== null && a.rows.length > 0 && createElement('ul', null, ...a.rows.map(a.row)), a.around)
}

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'ask', state: 'waiting', title: 'Add a tag to order 9001', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true,
  chatId: null, askedBy: 'm_Admin', askedAt: instant(1000), serverNow: instant(2000), can: { ...NONE, allowOnce: true, alwaysAllow: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...o,
})
const question = (o: Partial<Question> = {}): Question => ({
  id: 'q_CCCCCCCCCCCCCCCCCCCCCC', state: 'open', question: 'Which box size?', options: ['Small', 'Large'], chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE',
  askedAt: instant(1000), expiresAt: instant(9000), answer: null, answeredBy: null, answeredAt: null, ...o,
})
const permission = (o: Partial<Permission> = {}): Permission => ({
  id: 'pg_BBBBBBBBBBBBBBBBBBBBBB', rev: 4, holder: { kind: 'member', memberId: 'm_Admin' }, operation: 'shopify.order.tag_add', title: 'Add tags to orders',
  tool: { accountId: 'shopify:store', label: 'Shopify' }, scope: 'Store A', perDay: 50, limits: { perDay: 50, unitsMax: 1, unitsLabel: 'orders', effectivePerDay: 50 }, grantedBy: 'm_Admin', grantedAt: instant(1000), can: { remove: true }, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.actions, fake.questions, fake.answerQuestion, fake.permissions, fake.removePermission, fake.answerAction]) f.mockReset()
  fake.approvals.clear(); fake.changed.clear(); fake.toasts = []; fake.opened = []; fake.settings = []; badge.reads = 0; badge.count = 0; badge.brandPerson = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })

const flush = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
/** A live notice naming `list`: every page listening for it is told, as the client tells them. */
const stale = (list: string) => { for (const e of [...fake.changed]) if (e.lists.includes(list)) e.l() }
const show = async (el: Parameters<typeof root.render>[0]) => { await act(async () => root.render(el)); await flush() }
const label = (b: HTMLButtonElement) => b.getAttribute('aria-label') ?? (b.matches('[data-question-option]') ? b.querySelector('.flex-1')!.textContent : null) ?? [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = (within: ParentNode = host) => [...within.querySelectorAll('button')].map(label)
/** The requests, by section: what each is called. */
const rows = (section?: string) => [...host.querySelectorAll(`${section ? `[data-section="${section}"]` : ''}[data-request]`)].map(r => r.getAttribute('aria-label'))
/** What the page hands the badge and its header's count. */
const count = () => String(badge.count)
/** A request's card, by a word of its title: the first one unless named. */
const cardOf = (title = '') => {
  const r = [...host.querySelectorAll<HTMLElement>('[data-request]')].find(x => x.getAttribute('aria-label')!.includes(title))
  if (!r) throw new Error(`no request ${title}: ${rows().join(', ')}`)
  return r
}
const press = async (name: string, within: ParentNode = document.body) => {
  const b = [...within.querySelectorAll('button')].find(x => label(x) === name || x.textContent === name)
  if (!b) throw new Error(`no button ${name}: ${buttons(within).join(', ')}`)
  await act(async () => { b.click() })
  await flush()
}

describe('the demo looks as before', () => {
  test('with no actions or questions, Approvals adds nothing', async () => {
    fake.actions.mockResolvedValue([]); fake.questions.mockResolvedValue([])
    await show(createElement(AgentAsks))
    expect(rows()).toEqual([])
    expect(host.querySelector('[data-approvals-empty]')).not.toBeNull()
    expect(fake.actions).toHaveBeenCalledWith({ states: ['waiting', 'approved', 'sending', 'needs_check'] })
  })
  test('with no actions, Activity adds nothing', async () => {
    fake.actions.mockResolvedValue([]); fake.permissions.mockResolvedValue([])
    await show(createElement(ActionRows, { needle: '' }))
    expect(host.innerHTML).toBe('')
  })
})

describe('a live notice that Approvals changed (S2b)', () => {
  test('a question asked while the questions read of an earlier notice is out still shows: the later notice reads once more', async () => {
    fake.actions.mockResolvedValue([])
    fake.questions.mockResolvedValueOnce([])
    await show(createElement(AgentAsks))
    let answerFirst!: (q: Question[]) => void
    fake.questions.mockReturnValueOnce(new Promise<Question[]>(r => { answerFirst = r })).mockResolvedValueOnce([question()])
    // An action changes: the first notice's read starts, made before the question's row.
    await act(async () => { fake.approvals.forEach(l => l()) })
    // The agent asks 100 ms later: the second notice lands while that read is out.
    await act(async () => { await new Promise(r => setTimeout(r, 0)); fake.approvals.forEach(l => l()) })
    await act(async () => { answerFirst([]) })
    await flush(); await flush()
    expect(fake.questions).toHaveBeenCalledTimes(3)
    expect(host.textContent).toContain('Which box size?')
  })
})

describe('before `me()` is in', () => {
  test('Approvals, Always allowed and Activity read nothing and show nothing', async () => {
    badge.brandPerson = false
    await show(createElement(AgentAsks))
    expect(rows()).toEqual([])
    for (const el of [createElement(Permissions), createElement(ActionRows, { needle: '' })]) {
      await show(el)
      expect(host.innerHTML).toBe('')
    }
    expect([fake.actions, fake.questions, fake.permissions].map(f => f.mock.calls.length)).toEqual([0, 0, 0])
  })
})

describe('Approvals: questions and actions', () => {
  test('Needs your OK counts only the cards this person can act on: their own card with nothing to press is listed, not counted', async () => {
    fake.actions.mockResolvedValue([card(), card({ id: 'ac_HHHHHHHHHHHHHHHHHHHHHH', title: 'Tag order 8', can: NONE })]); fake.questions.mockResolvedValue([])
    await show(createElement(AgentAsks))
    expect(count()).toBe('1')
    expect([rows('quick'), rows('team')]).toEqual([['Add a tag to order 9001'], ['Tag order 8']])
  })
  test('their own card with nothing to press, and nothing else waiting, still shows, with no count: never a blank page', async () => {
    fake.actions.mockResolvedValue([card({ approverKind: 'admins', waitingFor: 'an admin', can: NONE })]); fake.questions.mockResolvedValue([])
    await show(createElement(AgentAsks))
    expect(count()).toBe('0')
    expect(rows('team')).toHaveLength(1)
    expect(cardOf().querySelector('[data-action-card]')).not.toBeNull()
  })
  test("an admin sees a member's card apart, under Waiting on your team, saying whose it is", async () => {
    fake.actions.mockResolvedValue([card(), card({ id: 'ac_GGGGGGGGGGGGGGGGGGGGGG', askedBy: 'm_Dana', title: 'Tag order 7', can: NONE })]); fake.questions.mockResolvedValue([])
    await show(createElement(AgentAsks))
    expect([count(), rows('quick'), rows('team')]).toEqual(['1', ['Add a tag to order 9001'], ['Tag order 7']])
    expect(cardOf('Tag order 7').textContent).toContain('Waiting for Dana Kim')
    expect(cardOf('Tag order 7').querySelectorAll('button')).toHaveLength(0)
  })
  test("a member's admins card this admin may answer is theirs: under Needs your OK, saying who asked", async () => {
    fake.actions.mockResolvedValue([card({ id: 'ac_HHHHHHHHHHHHHHHHHHHHHH', kind: 'exact', askedBy: 'm_Dana', title: 'Refund $5.00 (USD) on order 9001', approverKind: 'admins', guardrail: 'money', can: { ...NONE, approve: true, deny: true } })])
    fake.questions.mockResolvedValue([])
    await show(createElement(AgentAsks))
    expect([rows('alone'), rows('team')]).toEqual([['Refund $5.00 (USD) on order 9001'], []])
    expect(cardOf().textContent).toContain('Dana Kim asks an admin')
    expect(buttons(cardOf())).toEqual(['Approve', 'Change something', 'No'])
  })
  test('a batch answered here reads the list again: the card that took its later items joins the end, the answered one stays', async () => {
    const batch = (id: string, n: number, o: Partial<ActionCard> = {}) => card({
      id, kind: 'exact', title: `${n} changes in Shopify`, lines: [], can: { ...NONE, approve: true, deny: true },
      batch: { itemCount: n, firstLines: [], firstRows: [], totals: { records: n, units: n, unitsLabel: 'orders' } }, ...o,
    })
    fake.actions.mockResolvedValueOnce([batch('ac_JJJJJJJJJJJJJJJJJJJJJJ', 12)]).mockResolvedValueOnce([batch('ac_KKKKKKKKKKKKKKKKKKKKKK', 3)])
    fake.questions.mockResolvedValue([])
    fake.answerAction.mockResolvedValue(batch('ac_JJJJJJJJJJJJJJJJJJJJJJ', 12, { rev: 2, state: 'denied', can: NONE }))
    await show(createElement(AgentAsks))
    await press('No', host)
    expect(fake.answerAction).toHaveBeenCalledWith('ac_JJJJJJJJJJJJJJJJJJJJJJ', 1, 'deny', { upTo: 12, totals: { records: 12, units: 12 } })
    expect(rows()).toEqual(['3 changes in Shopify'])
    expect(host.querySelector('[data-said]')?.textContent).toContain('12 changes in Shopify. You said no. Nothing went out.')
  })
  test("issue 580: a member's Needs a check the admin may resolve, and an admins card in its hold they may undo, are theirs", async () => {
    fake.actions.mockResolvedValue([
      card({ id: 'ac_LLLLLLLLLLLLLLLLLLLLLL', askedBy: 'm_Dana', title: 'Tag order 8', state: 'needs_check', can: { ...NONE, resolve: true } }),
      card({ id: 'ac_MMMMMMMMMMMMMMMMMMMMMM', kind: 'exact', askedBy: 'm_Dana', title: 'Refund order 9', approverKind: 'admins', state: 'approved', sendAt: instant(12_000), can: { ...NONE, undo: true } }),
      card({ id: 'ac_NNNNNNNNNNNNNNNNNNNNNN', askedBy: 'm_Dana', title: 'Tag order 10', can: NONE }),
    ])
    fake.questions.mockResolvedValue([])
    await show(createElement(AgentAsks))
    expect([rows('alone'), rows('quick'), rows('team')]).toEqual([['Tag order 8'], ['Refund order 9'], ['Tag order 10']])
  })
  test('both sections show with their counts; a failed read says so and reads again', async () => {
    fake.actions.mockResolvedValue([card()]); fake.questions.mockResolvedValue([question()])
    await show(createElement(AgentAsks))
    expect([count(), rows('answer'), rows('quick')]).toEqual(['2', ['Which box size?'], ['Add a tag to order 9001']])
    expect(cardOf().querySelector('[data-question]')).not.toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    fake.questions.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    await show(createElement(AgentAsks))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load what your Inhouse agent asked you.")
    await press('Retry', host)
    expect(host.querySelectorAll('[data-question]')).toHaveLength(1)
  })
  test('an answer is the option itself; the card then says what was answered', async () => {
    fake.actions.mockResolvedValue([]); fake.questions.mockResolvedValue([question()])
    fake.answerQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Large', answeredBy: 'm_Admin', answeredAt: instant(3000) }))
    await show(createElement(AgentAsks))
    expect(buttons(cardOf())).toEqual(['Open the task: Which box size?', 'Small', 'Large'])
    expect(cardOf().querySelector('[data-question-task]')?.textContent).toBe('Reorder the boxes')
    await press('Open the task: Which box size?', host)
    expect(fake.opened).toEqual(['c_EEEEEEEEEEEEEEEEEEEEEE'])
    await press('Large', host)
    expect(fake.answerQuestion).toHaveBeenCalledWith('q_CCCCCCCCCCCCCCCCCCCCCC', 'Large')
    expect(host.querySelector('[data-said]')?.textContent).toContain('Which box size? You answered: Large')
    expect(badge.reads).toBeGreaterThan(0)
    expect(rows()).toEqual([])
  })
  test('answered first by someone else, or expired: the card says so', async () => {
    fake.actions.mockResolvedValue([]); fake.questions.mockResolvedValue([question()])
    fake.answerQuestion.mockRejectedValueOnce(new AgentError('conflict', 'x', { current: question({ state: 'answered', answer: 'Small', answeredBy: 'm_Dana', answeredAt: instant(3000) }) as unknown as Record<string, unknown> }))
    await show(createElement(AgentAsks))
    await press('Large', host)
    expect(host.textContent).toContain('Someone answered first: Small')
  })
  test('kept but not delivered: the same answer can be sent again', async () => {
    fake.actions.mockResolvedValue([]); fake.questions.mockResolvedValue([question()])
    fake.answerQuestion.mockRejectedValueOnce(new AgentError('unavailable', 'x')).mockResolvedValueOnce(question({ state: 'answered', answer: 'Small', answeredBy: 'm_Admin', answeredAt: instant(3000) }))
    await show(createElement(AgentAsks))
    await press('Small', host)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Your answer may not have reached the task.')
    await press('Try again', host)
    expect(fake.answerQuestion.mock.calls).toEqual([['q_CCCCCCCCCCCCCCCCCCCCCC', 'Small'], ['q_CCCCCCCCCCCCCCCCCCCCCC', 'Small']])
    expect(host.textContent).toContain('You answered: Small')
  })
})

describe('Settings: Always allowed', () => {
  test('each permission with whose it is; Remove only where allowed, after asking, at the rev read', async () => {
    fake.permissions.mockResolvedValue([permission(), permission({ id: 'pg_DDDDDDDDDDDDDDDDDDDDDD', holder: { kind: 'member', memberId: 'm_Dana' }, title: 'Post in a channel', can: { remove: false } })])
    fake.removePermission.mockResolvedValue([permission({ id: 'pg_DDDDDDDDDDDDDDDDDDDDDD', holder: { kind: 'member', memberId: 'm_Dana' }, title: 'Post in a channel', can: { remove: false } })])
    await show(createElement(Permissions))
    expect(host.textContent!.replaceAll('\u00a0', ' ')).toContain('Store A · Up to 50 orders a day, 1 at a time')
    expect(host.textContent).toContain('Dana Kim')
    expect(buttons()).toEqual(['Remove: Add tags to orders'])
    await press('Remove: Add tags to orders', host)
    expect(fake.removePermission).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('“Add tags to orders” goes back to waiting for an approval each time, unless another auto-approval covers it.')
    await press('Ask first', document.body.querySelector('[role="alertdialog"], [role="dialog"]') ?? document.body)
    expect(fake.removePermission).toHaveBeenCalledWith('pg_BBBBBBBBBBBBBBBBBBBBBB', 4)
    expect(host.textContent).not.toContain('Add tags to orders')
    expect(fake.toasts).toEqual(['Removed. Inhouse asks first, unless another auto-approval covers it.'])
  })
  test('a permission given or removed elsewhere shows without the page opening again', async () => {
    fake.permissions.mockResolvedValueOnce([permission()]).mockResolvedValueOnce([])
    await show(createElement(Permissions))
    expect(buttons()).toEqual(['Remove: Add tags to orders'])
    // The server says the permissions changed (another tab removed it, or an Admin lowered its limit).
    await act(async () => { stale('permissions') })
    await flush()
    expect(fake.permissions).toHaveBeenCalledTimes(2)
    expect(buttons()).toEqual([])
    expect(host.textContent).toContain('Nothing yet.')
    // A list this page doesn't show reads nothing.
    await act(async () => { stale('routines') })
    await flush()
    expect(fake.permissions).toHaveBeenCalledTimes(2)
  })
  test('a read behind the page that fails (a laptop awake before its network) leaves the list as it was, and says so in the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.permissions.mockResolvedValueOnce([permission()]).mockRejectedValueOnce(new AgentError('unavailable', 'x')).mockResolvedValueOnce([])
    await show(createElement(Permissions))
    await act(async () => { stale('permissions') })
    await flush()
    expect(fake.permissions).toHaveBeenCalledTimes(2)
    expect(buttons()).toEqual(['Remove: Add tags to orders'])
    expect(host.textContent).not.toContain("Couldn't load")
    expect(warn).toHaveBeenCalledTimes(1)
    // The next change reads again, and lands.
    await act(async () => { stale('permissions') })
    await flush()
    expect(buttons()).toEqual([])
    warn.mockRestore()
  })
  test('the first read failing still says so on the page, with Retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.permissions.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    await show(createElement(Permissions))
    expect(buttons()).toContain('Retry')
    warn.mockRestore()
  })
  test('a change that lands while the read is out reads once more after it, never beside it', async () => {
    let answer: ((items: Permission[]) => void) | null = null
    fake.permissions.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise<Permission[]>(r => { answer = r })).mockResolvedValueOnce([permission()])
    await show(createElement(Permissions))
    await act(async () => { stale('permissions') })
    // The second change lands while the first one's read is out: that read may have left before it was written.
    await act(async () => { stale('permissions') })
    await flush()
    expect(fake.permissions).toHaveBeenCalledTimes(2)
    await act(async () => { answer!([]) })
    await flush()
    expect(fake.permissions).toHaveBeenCalledTimes(3)
    expect(buttons()).toEqual(['Remove: Add tags to orders'])
  })
  test('none yet: an empty line; a stale Remove says so and reads again', async () => {
    fake.permissions.mockResolvedValueOnce([]).mockResolvedValueOnce([permission()]).mockResolvedValueOnce([permission({ rev: 5 })])
    await show(createElement(Permissions))
    expect(host.textContent).toContain('Nothing yet.')
    act(() => root.unmount()); root = createRoot(host)
    fake.removePermission.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    await show(createElement(Permissions))
    await press('Remove: Add tags to orders', host)
    await press('Ask first', document.body.querySelector('[role="alertdialog"], [role="dialog"]') ?? document.body)
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('This permission changed first. Here it is now.')
    expect(fake.permissions).toHaveBeenCalledTimes(3)
  })
})

describe('Activity: Stop allowing this', () => {
  test("an action that moved on elsewhere (the agent's work, another tab's answer) shows its new state without the page opening again", async () => {
    fake.actions.mockResolvedValueOnce([card({ state: 'waiting' })]).mockResolvedValueOnce([card({ state: 'sent', result: 'Sent.', can: NONE })])
    fake.permissions.mockResolvedValue([])
    await show(createElement(ActionRows, { needle: '' }))
    expect(host.textContent).not.toContain('Sent.')
    await act(async () => { stale('activity') })
    await flush()
    expect(host.textContent).toContain('Add a tag to order 9001. Sent.')
    expect(fake.actions).toHaveBeenCalledTimes(2)
  })
  test('offered on an action that ran under a removable permission, removing that one; elsewhere not (issue 655)', async () => {
    fake.actions.mockResolvedValue([card({ state: 'sent', result: 'Sent.', can: NONE, permissionId: 'pg_BBBBBBBBBBBBBBBBBBBBBB' }), card({ id: 'ac_FFFFFFFFFFFFFFFFFFFFFF', state: 'denied', title: 'Post in #ops', tool: { accountId: 'slack:workspace', label: 'Slack' }, can: NONE })])
    fake.permissions.mockResolvedValue([permission()])
    fake.removePermission.mockResolvedValue([])
    await show(createElement(ActionRows, { needle: '' }))
    expect(host.textContent).toContain('Add a tag to order 9001. Sent.')
    expect(host.textContent).toContain('Post in #ops. You said no. Nothing went out.')
    expect(buttons()).toEqual(['Stop allowing this: Add a tag to order 9001'])
    await press('Stop allowing this: Add a tag to order 9001', host)
    expect(document.body.textContent).toContain('“Add tags to orders” goes back to waiting for an approval each time, unless another auto-approval covers it.')
    await press('Ask first', document.body.querySelector('[role="alertdialog"], [role="dialog"]') ?? document.body)
    expect(fake.removePermission).toHaveBeenCalledWith('pg_BBBBBBBBBBBBBBBBBBBBBB', 4)
    expect(buttons()).toEqual([])
  })
  test("a member's action, seen by an admin: says whose, and offers only that member's permission, naming them", async () => {
    fake.actions.mockResolvedValue([card({ state: 'sent', result: 'Sent.', askedBy: 'm_Dana', can: NONE, permissionId: 'pg_DDDDDDDDDDDDDDDDDDDDDD' })])
    // The admin's own permission on the same account isn't the one behind Dana's action: the card names Dana's.
    fake.permissions.mockResolvedValue([permission(), permission({ id: 'pg_DDDDDDDDDDDDDDDDDDDDDD', rev: 2, holder: { kind: 'member', memberId: 'm_Dana' } })])
    fake.removePermission.mockResolvedValue([permission()])
    await show(createElement(ActionRows, { needle: '' }))
    expect(host.textContent).toContain('Add a tag to order 9001. Sent.')
    await press('Stop allowing this: Add a tag to order 9001', host)
    expect(document.body.textContent).toContain("“Add tags to orders” goes back to waiting for Dana Kim's approval each time, unless another auto-approval covers it.")
    await press('Ask first', document.body.querySelector('[role="alertdialog"], [role="dialog"]') ?? document.body)
    expect(fake.removePermission).toHaveBeenCalledWith('pg_DDDDDDDDDDDDDDDDDDDDDD', 2)
  })
  test("a member's action an admin sees that a person answered: says whose, and offers no permission to stop (issue 727)", async () => {
    fake.actions.mockResolvedValue([card({ state: 'denied', askedBy: 'm_Dana', can: NONE })])
    fake.permissions.mockResolvedValue([permission({ id: 'pg_DDDDDDDDDDDDDDDDDDDDDD', rev: 2, holder: { kind: 'member', memberId: 'm_Dana' } })])
    await show(createElement(ActionRows, { needle: '' }))
    expect(host.textContent).toContain('Add a tag to order 9001. Dana Kim said no. Nothing went out.')
    expect(buttons()).toEqual([])
  })
  test('a read behind the page that fails leaves the rows and their permissions as they were', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.actions.mockResolvedValueOnce([card({ state: 'sent', result: 'Sent.', can: NONE, permissionId: 'pg_BBBBBBBBBBBBBBBBBBBBBB' })]).mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    fake.permissions.mockResolvedValueOnce([permission()]).mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    await show(createElement(ActionRows, { needle: '' }))
    const before = host.innerHTML
    expect(buttons()).toEqual(['Stop allowing this: Add a tag to order 9001'])
    await act(async () => { stale('activity') })
    await flush()
    expect(fake.actions).toHaveBeenCalledTimes(2)
    expect(host.innerHTML).toBe(before)
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
  test("a read that fails shows nothing, and says so in the console", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.actions.mockRejectedValue(new AgentError('unavailable', 'x')); fake.permissions.mockRejectedValue(new AgentError('unavailable', 'x'))
    await show(createElement(ActionRows, { needle: '' }))
    expect(host.innerHTML).toBe('')
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
  test('two permissions on the tool: the row names the one its action ran under; an answered action offers none; the search narrows the rows (issue 655)', async () => {
    fake.actions.mockResolvedValue([card({ state: 'sent', result: 'Sent.', can: NONE, permissionId: 'pg_DDDDDDDDDDDDDDDDDDDDDD' }), card({ id: 'ac_FFFFFFFFFFFFFFFFFFFFFF', state: 'sent', result: 'Sent.', title: 'Add a tag to order 9002', can: NONE })])
    fake.permissions.mockResolvedValue([permission(), permission({ id: 'pg_DDDDDDDDDDDDDDDDDDDDDD', title: 'Cancel orders' })])
    await show(createElement(ActionRows, { needle: '' }))
    expect(buttons()).toEqual(['Stop allowing this: Add a tag to order 9001'])
    await press('Stop allowing this: Add a tag to order 9001', host)
    expect(document.body.textContent).toContain('“Cancel orders” goes back to waiting for an approval each time, unless another auto-approval covers it.')
    expect(fake.settings).toEqual([])
    expect(fake.removePermission).not.toHaveBeenCalled()
    await show(createElement(ActionRows, { needle: 'nothing like it' }))
    expect(host.innerHTML).toBe('')
  })
})
