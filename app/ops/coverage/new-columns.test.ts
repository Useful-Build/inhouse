// What a column someone adds has to answer before it ships: does it name a person (then deletion and export must know it),
// does it say whose the row is (then the row is theirs alone), and may an Admin's export show it when the row is somebody
// else's? Nothing breaks when one is forgotten: a teammate's private work just goes out in a file, or outlives them. So
// the questions are asked here, of every table as the migrations leave it. ops/export/brand-for-caller.test.ts holds what
// each person should get.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { BRAND_FOR_CALLER } from '../export/brand-for-caller.ts'
import { tables } from '../tables/index.ts'

const d1 = tables.filter(t => t.kind === 'd1')
const columnsOf = async (table: string): Promise<string[]> => {
  const { results } = await env.DB.prepare(`PRAGMA table_info("${table}")`).all<{ name: string }>()
  if (results.length === 0) throw new Error(`the migrations leave no table ${table}`)
  return results.map(c => c.name)
}

/** One line for each name found that isn't on a list here, and for each on the list that isn't found: what to do about it. */
const unlike = (found: string[], listed: string[], toDo: string, whenGone: string): string[] =>
  [...found.filter(n => !listed.includes(n)).map(n => `${n} ${toDo}`), ...listed.filter(n => !found.includes(n)).map(n => `${n} ${whenGone}`)]

describe('a column that names a person', () => {
  /** How our columns that hold a member's id are called. */
  const PERSON = /(?:^|_)(?:by|of|assigned_to|owner|member|approver|target|(?:owner|creator|actor|author|assignee|recipient|subject|target|member|person|user)_id)$/
  /** Columns called so that hold something else, and what. */
  const NOT_A_MEMBER: Record<string, string> = {
    'eval_slack_message.user_id': "one of the eval's invented Slack people",
    'eval_write_log.item_of': 'the batch it is part of',
    'slack_links.user_id': "a Slack account's id; the row goes with its member_id",
    'slack_settings.bot_user_id': "the app's own Slack user",
  }

  it('is one of its table\'s person keys (ops/tables), so a deletion and a person\'s own export find it', async () => {
    const called = (await Promise.all(d1.map(async t => (await columnsOf(t.name)).filter(c => PERSON.test(c)).map(c => `${t.name}.${c}`)))).flat()
    const keys = d1.flatMap(t => t.personKeys.map(k => `${t.name}.${k.split(':')[0]}`))
    expect(unlike(
      called.filter(c => !keys.includes(c)), Object.keys(NOT_A_MEMBER),
      "is called like a member's id: add it to its table's personKeys in ops/tables, or say in NOT_A_MEMBER what it holds.",
      'is gone, or a person key now: take it out of NOT_A_MEMBER.',
    )).toEqual([])
  })

  it('is called like one: a key by another name would hide the next one called so', () => {
    const plain = d1.flatMap(t => t.personKeys.filter(k => !k.includes(':') && !k.endsWith('_json')).map(k => `${t.name}.${k}`))
    expect(plain.filter(k => !PERSON.test(k.split('.')[1]!))).toEqual(['members.id'])
  })
})

describe("an Admin's export of a row that is somebody else's", () => {
  const ME = 'm_me'
  const OTHER = 'm_other'
  /** A row as the export takes it, where it takes only some: what differs from a row of made-up values. */
  const TAKEN: Record<string, Record<string, string | number | null>> = {
    members: { kind: 'person' },
    memories: { scope: 'brand', status: 'active', owner_id: null },
    notify_channels: { removed_at_ms: null },
    questions: { asked_of: 'admins' },
    tool_connections: { owner: null, owner_known: 1 },
  }
  /** The same for a row with an owner. */
  const OWNED: typeof TAKEN = {
    memories: { scope: 'person', status: 'active' },
    tool_connections: { owner_known: 1 },
  }
  const isPerson = (table: string, column: string) => d1.find(t => t.name === table)!.personKeys.includes(column)

  /** The columns of `table`'s row that `ME`'s export shows, or none when the row stays in. The people in it are `OTHER`, but for `row`. */
  const shown = async (table: string, columns: readonly string[], row: Record<string, string | number | null>): Promise<string[]> => {
    const policy = BRAND_FOR_CALLER[table]!
    if (policy.kind === 'whole') return [...columns]
    if (policy.kind !== 'rows') throw new Error(`${table} is a table with the policy of a file store`)
    const caller = { kind: 'person' as const, memberId: ME }
    const { where, params } = policy.where(caller)
    const values = columns.map(c => (c in row ? row[c]! : c.endsWith('_json') ? '{}' : isPerson(table, c) ? OTHER : c))
    // The row stands in for the table under its name, so none of the table's own checks turns a made-up one away.
    const found = await env.DB.prepare(
      `WITH "${table}"(${columns.map(c => `"${c}"`).join(', ')}) AS (SELECT ${columns.map(() => '?').join(', ')}) `
      + `SELECT *${policy.columns ? `, ${policy.columns}` : ''} FROM "${table}" WHERE ${where}`,
    ).bind(...values, ...params).first()
    if (found === null) return []
    const out = policy.project ? policy.project(found, caller) : found
    return columns.filter((c, i) => c in out && (out[c] !== null || values[i] === null))
  }

  const exported = d1.filter(t => t.export).map(t => t.name)

  it('stays in when it has an owner, who gets it alone', async () => {
    const owned: string[] = []
    const problems: string[] = []
    for (const table of exported) {
      const columns = await columnsOf(table)
      const owner = columns.find(c => c === 'owner' || c === 'owner_id')
      if (owner === undefined) continue
      owned.push(table)
      const rowOf = (memberId: string) => shown(table, columns, { ...OWNED[table], [owner]: memberId })
      if ((await rowOf(ME)).length === 0) problems.push(`${table}: its own owner gets nothing. Say in OWNED how the export takes a row.`)
      if ((await rowOf(OTHER)).length > 0) problems.push(`${table}: another person's row goes out. Its policy in brand-for-caller.ts must ask who owns the row.`)
    }
    expect(owned).toEqual(expect.arrayContaining(['chats', 'memories', 'settings']))
    expect(problems).toEqual([])
  })

  /** What of such a row goes out, by table, when the table has one column more than anybody has heard of. */
  const goesOut = async (): Promise<[table: string, columns: string[]][]> =>
    Promise.all(exported.map(async t => [t, await shown(t, [...await columnsOf(t), 'a_new_column'], TAKEN[t] ?? {})]))

  /** Tables such a row never leaves: their policy asks whose chat, setting or connection it is. */
  const STAYS_IN = ['chat_files', 'chat_messages', 'chats', 'settings', 'tool_calls', 'tool_connection_tools']

  it('never leaves a table that asks whose it is', async () => {
    expect(unlike(
      (await goesOut()).filter(([, columns]) => columns.length === 0).map(([table]) => table), STAYS_IN,
      'gives no row to check: say in TAKEN how the export takes one, or add it to STAYS_IN when its policy asks whose the row is.',
      "gives an Admin another person's row: its policy in brand-for-caller.ts must ask whose it is.",
    )).toEqual([])
  })

  /** A column that leads to the work a row came from. */
  const LEADS_TO_WORK = /(?:^|_)(?:chat|run|turn|job|tool_use)_id$/
  /** Such columns that go out all the same, and why they may. */
  const ANY_ADMIN_MAY_READ: Record<string, string> = { 'today_picks.run_id': "the morning check's own run" }

  it('goes out without the chat or run it came from', async () => {
    expect(unlike(
      (await goesOut()).flatMap(([table, columns]) => columns.filter(c => LEADS_TO_WORK.test(c)).map(c => `${table}.${c}`)), Object.keys(ANY_ADMIN_MAY_READ),
      "leads to somebody's chat or run and goes out to every Admin: cut it in brand-for-caller.ts.",
      "doesn't go out any more: take it out of ANY_ADMIN_MAY_READ.",
    )).toEqual([])
  })

  /**
   * An export that cuts some columns of such a row lets every other through, so one added later goes out unless somebody
   * thinks of it. What goes out, by table. A column of yours that fails here: cut it in brand-for-caller.ts, or add it to
   * its line when every Admin already sees it on the page that policy names.
   */
  const GOES_OUT: Record<string, string> = {
    activity_lines: 'actor_id at_ms fields_json id kind min_stage n source source_key subject_id template',
    audit_log: 'action actor_id args_json at_ms id req_id target_id target_kind',
    memories: 'changed_by created_at_ms created_by earlier_text id last_used_at_ms n owner_id pending_at_ms pending_by pending_text req_id rev scope status text updated_at_ms used_count',
    outbox_actions: 'account_gen account_id approved_at_ms approved_by approved_epoch approved_rev approved_upto approver approver_kind args_json asked_by attempt card_json claimed_at_ms coalesce_key created_at_ms detail_json error_code expires_at_ms final_at_ms grant_id group_id group_step guardrail id instruction_sha items_n kind lapsed_reason mark_rev operation origin payload_hash policy_rev records report resolved_at_ms resolved_by result_json rev routine_id scope_json scope_key send_at_ms stamp state units updated_at_ms verdict via',
    outbox_items: 'action_id args_json attempt claimed_at_ms created_at_ms detail_json error_code final_at_ms item_id line moved_from n not_before_ms payload_hash records resolved_at_ms resolved_by result_json stamp state throttles units updated_at_ms',
    questions: 'answer answered_at_ms answered_by answers_json asked_as asked_of connect_json connect_who created_at_ms delete_json delivered_at_ms ended_at_ms expires_at_ms id options_json question req_id state steps_json',
    routine_slots: 'claimed_at_ms client_key creator_id deadline_ms due_at_ms failed_step failure kind left_out_json local_date local_time next_attempt_ms outcome prompt_text read_areas_json reason requested_by result_text routine_id routine_rev skipped_tools_json slot_key started_at_ms state submit_failures submit_json tz',
    routines: 'catch_up_within_min checked_until_ms created_at_ms creator_id days_mask deleted_at_ms description enabled hour id instruction instruction_by kind last_slot_key minute missed month_day more_days_mask more_times name need origin prompt_ref purged_at_ms req_id rev updated_at_ms',
    today_fixes: 'answered_at_ms closed_at_ms fixed_at_ms id item_id kind line outcome records_json started_at_ms started_by stopped_at_ms',
    today_items: 'claimed_at_ms created_at_ms first_slot_key found_claimed_at_ms id item_json key local_date slot_key',
    usage_turns: 'final member_id model model_micro_json month reserved_micro runner_cost_micro settled_micro source',
  }

  it('shows a column added later only when somebody chose to', async () => {
    const cuts = (await goesOut()).filter(([table, columns]) => {
      const policy = BRAND_FOR_CALLER[table]!
      // An export that lists what it shows never shows a column it hasn't heard of, and one that takes a whole row chose to.
      return policy.kind === 'rows' && policy.project !== undefined && columns.includes('a_new_column')
    })
    expect(unlike(
      cuts.flatMap(([table, columns]) => columns.filter(c => c !== 'a_new_column').map(c => `${table}.${c}`)),
      Object.entries(GOES_OUT).flatMap(([table, columns]) => columns.split(' ').map(c => `${table}.${c}`)),
      'goes out to every Admin: cut it in brand-for-caller.ts, or add it to GOES_OUT when each of them already sees it.',
      "doesn't go out any more: take it out of GOES_OUT.",
    )).toEqual([])
  })
})
