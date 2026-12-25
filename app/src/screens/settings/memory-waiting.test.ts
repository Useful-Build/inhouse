// The Team memory page's waiting facts. Ways it can fail, written first: the section shows for someone without
// `approveMemory`, or with nothing waiting (an empty section); it sits below the team's rules instead of above; a row
// loses its fact's text, who saved it or when; Approve or Reject runs the other decision or the wrong fact; a fact's text
// is read as anything but plain text; the demo (no waiting facts) changes; a Member gets a Forget on a team rule, which only an
// Admin may forget, or loses it on their own.
import { expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { allowance } = await import('./allowance')
type Env = Parameters<typeof settingsPage>[1]

const at = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10) }
const fact = (key: string, text: string) => ({ key, text, source: 'Priya told your Inhouse agent in a task', at, rev: 2, scope: 'brand' as const, waiting: true as const, kind: 'memory' as const })
const WAITING = [fact('mem_one', 'Kestrel wants PDFs'), fact('mem_two', '**Ship** [heavy](https://example.test) orders by courier')]
type W = NonNullable<Env['waiting']>
const list = (facts: typeof WAITING, o: { status?: W['state']['status']; deciding?: string[]; reading?: boolean; decide?: W['decide']; retry?: () => void } = {}): W => ({
  state: { status: o.status ?? 'ready', facts, deciding: new Set(o.deciding ?? []), reading: o.reading ?? false }, decide: o.decide ?? (() => {}), retry: o.retry ?? (() => {}),
})

function page(o: Partial<Env> = {}, approve = true, tab = 'team-memory') {
  const data = agent.read()
  const noop = () => {}
  const me = agent.me()
  const notify: Env['notify'] = { status: 'idle', list: null, available: null, pickerError: null, pickerLoading: false, truncated: false, canEdit: false, busy: false, add: noop, remove: noop, setAlerts: noop, setSummary: noop, retry: noop }
  const env: Env = {
    agent: agent.getSnapshot(), data, spent: data.usage.total, phone: false,
    openPop: noop, openSettings: noop, newChat: noop, goSkills: noop, togglePause: noop,
    theme: 'system', setTheme: noop, toast: noop, forget: noop, download: noop, setRole: noop,
    me: me && { ...me, can: { ...me.can, approveMemory: approve } }, invite: noop, removeMember: noop, product: false,
    loadingMore: false, loadMore: noop, exportFromServer: null, exportDataFromServer: null, notify, ...o,
  }
  return settingsPage(tab, env)
}

it('an approver sees "Pending approval" first, one row per fact with its text, who and when, Approve and Reject', () => {
  const decided: [string, number, boolean][] = []
  const p = page({ waiting: list(WAITING, { decide: (key, rev, approved) => { decided.push([key, rev, approved]) } }) })
  expect(p.sections[0].label).toBe('Pending approval')
  const rows = p.sections[0].rows
  expect(rows.map(r => [r.title, r.kind, r.value, r.need, r.can])).toEqual([
    ['Kestrel wants PDFs', 'button', 'Approve', 0, 'approveMemory'],
    ['**Ship** [heavy](https://example.test) orders by courier', 'button', 'Approve', 0, 'approveMemory'],
  ])
  expect(rows[0].desc).toMatch(/^Priya told your Inhouse agent in a task, /)
  expect(rows.map(r => r.also?.label)).toEqual(['Reject', 'Reject'])
  // Each button says which rule it acts on; Reject asks first.
  expect(rows.map(r => [r.ariaLabel, r.also?.ariaLabel])).toEqual([
    ['Approve: Kestrel wants PDFs', 'Reject: Kestrel wants PDFs'],
    ['Approve: **Ship** [heavy](https://example.test) orders by courier', 'Reject: **Ship** [heavy](https://example.test) orders by courier'],
  ])
  expect(rows[0].also?.ask).toEqual({ title: 'Reject this rule?', text: "Your Inhouse agent won't use it.", action: 'Reject' })
  expect(rows.map(r => r.busy)).toEqual([false, false])
  rows[1].onClick!()
  rows[0].also!.go()
  expect(decided).toEqual([['mem_two', 2, true], ['mem_one', 2, false]])
  // The team's own rules and the switches follow.
  expect(p.sections.at(-1)?.label).toBe('How team rules are saved')
})

it('no section with nothing waiting, for someone without approveMemory, or before the list is read', () => {
  const labels = (p: ReturnType<typeof page>) => p.sections.map(s => s.label)
  expect(labels(page({ waiting: list([]) }))).not.toContain('Pending approval')
  expect(labels(page({ waiting: list(WAITING) }, false))).not.toContain('Pending approval')
  expect(labels(page({ waiting: list([], { status: 'refused' }) }))).not.toContain('Pending approval')
  expect(labels(page({ waiting: list([], { status: 'unread' }) }))).not.toContain('Pending approval')
  expect(labels(page())).not.toContain('Pending approval')
})

it('a row whose decision is on its way waits (busy); the others do not', () => {
  const rows = page({ waiting: list(WAITING, { deciding: ['mem_two'] }) }).sections[0].rows
  expect(rows.map(r => r.busy)).toEqual([false, true])
})

it('a failed read says so, with Retry, in the section', () => {
  let retried = 0
  const p = page({ waiting: list([], { status: 'failed', retry: () => { retried++ } }) })
  expect(p.sections[0].label).toBe('Pending approval')
  expect(p.sections[0].rows.map(r => [r.title, r.kind, r.value, r.can])).toEqual([["Couldn't load pending rules.", 'button', 'Retry', 'approveMemory']])
  p.sections[0].rows[0].onClick!()
  expect(retried).toBe(1)
  expect(p.sections[0].rows[0].busy).toBe(false)
  // While the read is out, Retry waits.
  expect(page({ waiting: list([], { status: 'failed', reading: true }) }).sections[0].rows[0].busy).toBe(true)
})

it('a waiting fact with a review note shows the note before the source', () => {
  const noted = { ...fact('mem_contact', 'Support is help@brand.example'), note: "Has contact details. Approve only if they are the business's own." }
  const rows = page({ waiting: list([noted]) }).sections[0].rows
  expect(rows[0].desc).toMatch(/^Has contact details\. Approve only if they are the business's own\. · Priya told your Inhouse agent in a task, /)
})

it('a change shows the rule as it is now and the words it would have; a retirement says so; each asks its own question', () => {
  const now = fact('mem_change', 'We restock on Fridays')
  const rows = page({ waiting: list([{ ...now, proposed: 'We restock on Mondays' } as typeof now, { ...now, key: 'mem_retire', retiring: true } as typeof now]) }).sections[0].rows
  expect(rows.map(r => r.title)).toEqual(['Now: We restock on Fridays', 'Retire: We restock on Fridays'])
  expect(rows[0].desc).toMatch(/^Change to: We restock on Mondays · Priya told your Inhouse agent in a task, /)
  expect(rows.map(r => r.ariaLabel)).toEqual(['Approve: Change to: We restock on Mondays', 'Approve: Retire: We restock on Fridays'])
  expect(rows.map(r => r.also?.ask)).toEqual([
    { title: 'Reject this change?', text: 'The rule stays as it is now.', action: 'Reject' },
    { title: 'Keep this rule?', text: 'Your Inhouse agent will go on using it.', action: 'Reject' },
  ])
})

it('a row whose words changed since the page opened says so first, and its buttons send the revision it was opened at', () => {
  const sent: [number, boolean][] = []
  const changed = { ...fact('mem_change', 'We restock on Fridays'), proposed: 'We restock on Mondays', changed: true as const }
  const [row] = page({ waiting: list([changed], { decide: (_key, rev, approved) => { sent.push([rev, approved]) } }) }).sections[0].rows
  expect(row.desc).toMatch(/^Changed since you opened this · Change to: We restock on Mondays · Priya told/)
  row.onClick!()
  row.also!.go()
  expect(sent).toEqual([[2, true], [2, false]])
})

it('the page says when a team rule counts, and has no switch for it', () => {
  const rows = page().sections.at(-1)!.rows
  expect(rows.map(r => r.key ?? r.title)).toEqual(['Add a team rule'])
  expect(rows[0].desc).toBe('Describe a rule in a task in your own words. A team rule counts once an admin approves it.')
})

it('the demo page is as before: no waiting section, and the sections are the team groups then how rules are saved', () => {
  expect(page().sections.map(s => s.label)).toEqual([...agent.read().memory.team.map(g => g.group), 'How team rules are saved'])
})

it("Forget on a team rule is an Admin's; a person's own is always theirs", () => {
  const forgets = (tab: string, approve: boolean) => {
    const can = { ...agent.me()!.can, approveMemory: approve }
    const rows = page({}, approve, tab).sections.flatMap(s => s.rows).filter(r => r.value === 'Forget')
    expect(rows.length).toBeGreaterThan(0)
    return [...new Set(rows.map(r => allowance(r, can, true).control))]
  }
  expect(forgets('team-memory', false)).toEqual([false])
  expect(forgets('team-memory', true)).toEqual([true])
  expect(forgets('you-memory', false)).toEqual([true])
})
