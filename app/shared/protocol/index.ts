// The Worker <-> runner wire protocol. One schema set, parsed by the Worker with the app's zod and by the root
// runner with the runner's own zod (the zod-major check keeps them one dialect).
//
// Unknown fields: every object here is strict, so a field the other side doesn't know fails the parse loudly. Any change
// to a schema bumps PROTOCOL_VERSION; a side that still accepts the previous version keeps that version's schemas. An
// additive optional field gets a `<NAME>_VERSION` gate (as `BRAND_SKILLS_VERSION`): no side sends it below that version,
// so one schema reads both. A field may land before its version does: then the gate is above PROTOCOL_VERSION, nothing
// can send it, and the PR whose side first acts on it bumps PROTOCOL_VERSION to the gate.
// The one open shape is the SDK message inside an `sdk` event, passed through as data.
import { z } from 'zod'
import { badFileName } from '../files/names.ts'
import { BrandSkillFiles, brandSkillBytes } from './brand-skills.ts'
import { SKILLS_V5_BODY_MAX, SKILLS_V5_BYTES_MAX, SKILLS_V5_SKILLS_MAX } from './skill-caps.ts'
import { HOSTNAME, TYPED_LINK_MAX_CHARS, TYPED_LINKS_MAX, typedLinkKey } from './typed-links.ts'
import { RunTiming } from './timing.ts'
import { FILE_PARTS_MAX } from './parts.ts'
import { STRUCTURED_MAX_DEPTH, jsonDepth } from './json-depth.ts'

export { BootMarks, ContainerMarks, KEPT_FRESH_WHYS, type KeptFreshWhy, RunBoot, SPARE_WHYS, type SpareWhy, MCP_DOWN_STATUSES, MCP_SERVER_NAMES, McpDown, OWN_LIMITS, type OwnLimit, RunTiming, SDK_END_MAX, SDK_ERROR_KINDS, SDK_RESULT_KINDS, SdkEnd, SESSION_LINE_KINDS, SessionExit, CHECKPOINT_ENDS, STORE_OPS, StoreCalls, TIMING_TOOLS_MAX } from './timing.ts'
export { STRUCTURED_MAX_DEPTH, jsonDepth } from './json-depth.ts'
export * from './store.ts'
export * from './parts.ts'

export const PROTOCOL_VERSION = 12
/**
 * The versions this side speaks. The rule: the current one and the one before, so a Worker one version ahead still runs
 * chats. v1 was never deployed, so the rule started at v2. v3 (brand skills) adds `RunStart.brandSkills`, optional:
 * a v2 start is a v3 start without it. v4 adds the helper keys below the same way, so one schema reads
 * v3 and v4, and v2 is no longer spoken. v5 adds `FileCaps.maxAnswerBytes`, optional, the same way, so one schema
 * reads v4 and v5, and v3 is no longer spoken. v6 widens `RunStart.brandSkills` (35 skills, 24,000-character bodies,
 * 384 KiB) in the same schema, so one schema reads v5 and v6, and v4 is no longer spoken. v7 adds
 * `RunStart.webFetchTyped`, optional, so one schema reads v6 and v7, and v5 is no longer spoken. v8 adds the
 * `file_preview` run event (a deck's PDF preview), which a runner sends only to a Worker at v8 or above, so one schema
 * reads v7 and v8, and v6 is no longer spoken. v9 adds `RunStart.titleFrom`, optional, and the `title` run event a runner
 * sends only for a start that carried it, so one schema reads v8 and v9, and v7 is no longer spoken. v10 (the speed
 * milestone) adds `timing` on the terminal events and the `/boot` route, both only toward a Worker at v10, so one schema
 * reads v9 and v10, and v8 is no longer spoken. v11 adds `RunStart.toolStamp`, optional, which a Worker sends only to a
 * runner at v11, so one schema reads v10 and v11, and v9 is no longer spoken. v12 adds `parts` on the `file_saved` run
 * event, which a runner sends only to a Worker at v12 or above, so one schema reads v11 and v12; v10 stays spoken.
 */
export const ACCEPTED_VERSIONS: readonly number[] = [PROTOCOL_VERSION, 11, 10]
/** The first version whose `RunStart` may carry `brandSkills`. */
export const BRAND_SKILLS_VERSION = 3
/**
 * The first version whose `RunStart` may carry `agents`, `subagentModel` and `actions`, and whose `AuditEntry` may carry
 * `agentId` and `inputSha256`. The Worker drops the start's three for a runner below it
 * (`startForPeer`, in `server/do/runner/runner.ts`), and the runner drops the entry's two for a Worker below it
 * (`auditEntryForPeer`, on both of the entry's wire paths: `AuditPost` and the `audit` run event).
 */
export const HELPERS_VERSION = 4
/**
 * The first version whose `RunStart.fileCaps` may carry `maxAnswerBytes`. The Worker drops it for a runner below
 * it (`startForPeer`); that runner has no total of its own, and the Worker enforces the answer's total either way.
 */
export const ANSWER_BYTES_VERSION = 5
/**
 * The first version whose `RunStart.brandSkills` may exceed the v5 caps (35 skills, 24,000-character bodies, 384 KiB).
 * A runner below it has a strict schema of 25, 12,000 and 192 KiB, so the Worker cuts the list to those for it
 * (`startForPeer`), in name order, rather than have every chat of someone over them refused.
 */
export const SKILL_CAPS_VERSION = 6
/**
 * The first version whose `RunStart` may carry `webFetchTyped`. The Worker drops it for a runner below it
 * (`startForPeer`), so an older runner reads no typed link (its list alone, as before), and the runner refuses a start
 * below it that carries one.
 */
export const TYPED_LINKS_VERSION = 7
/**
 * The first version whose run may carry `file_preview` events and whose egress takes a deck's preview (a files-route
 * PUT with `x-inhouse-preview-of`). A runner makes no preview for a Worker below it (it converts nothing), so an older
 * Worker never sees either.
 */
export const PREVIEWS_VERSION = 8
/**
 * The first version whose `RunStart` may carry `titleFrom` and whose run may carry a `title` event. The Worker drops
 * `titleFrom` for a runner below it (`startForPeer`), and a runner sends `title` only for a start that carried it, so
 * an older side never sees either.
 */
export const TITLES_VERSION = 9
/**
 * The first version (the speed milestone's one bump) whose terminal events may carry `timing` and whose runner answers
 * `GET /boot`. Every field, event and route the milestone adds is gated on it: a runner strips `timing` for a Worker
 * below it (`terminalForPeer`), and a Worker asks `/boot` only of a runner it negotiated it with.
 */
export const SPEED_VERSION = 10
/**
 * The first version whose `RunStart` may carry `toolStamp`. The Worker drops it for a runner below it (`startForPeer`),
 * and a runner refuses a start below it that carries one; a runner that gets none reads its kept process's lists as before.
 */
export const TOOL_STAMP_VERSION = 11
/** `RunStart.noFiles` comes with the stamp's version: dropped for a runner below it (`startForPeer`), refused by one. */
export const NO_FILES_VERSION = TOOL_STAMP_VERSION
/**
 * The env names the Worker sets on a container start for the speed switches the runner reads (one value each, `1` on,
 * `0` off). Here, not in `server/speed-switches.ts`, because the runner's image carries `shared/protocol/` and nothing
 * of `server/`; that module re-exports them beside the Worker's own switches.
 */
export const RUNNER_SWITCH_ENV = {
  STREAM_LIVE: 'INHOUSE_STREAM_LIVE',
  AUDIT_BACKGROUND: 'INHOUSE_AUDIT_BACKGROUND',
  SESSION_KEEP: 'INHOUSE_SESSION_KEEP',
  SESSION_PRESTART: 'INHOUSE_SESSION_PRESTART',
  STORE_DELTA_CHECK: 'INHOUSE_STORE_DELTA_CHECK',
} as const
/** The most characters of a chat's first message a start carries for its title (the topic is in its opening). */
export const TITLE_FROM_MAX_CHARS = 1000
/** The most characters of a `title` event's text: the model's words as they came, cut; the Worker cleans them. */
export const TITLE_TEXT_MAX_CHARS = 200

/** The start keys a runner below `HELPERS_VERSION` doesn't know (its strict schema would refuse the start). */
export const HELPER_START_KEYS = ['agents', 'subagentModel', 'actions'] as const
/** The audit entry keys a Worker below `HELPERS_VERSION` doesn't know. */
export const HELPER_AUDIT_KEYS = ['agentId', 'inputSha256'] as const

/**
 * A start as a runner speaking `version` may get it: without `brandSkills` below `BRAND_SKILLS_VERSION`, without the
 * helper keys below `HELPERS_VERSION`, without `fileCaps.maxAnswerBytes` below `ANSWER_BYTES_VERSION`, with its skills cut
 * to the v5 caps below `SKILL_CAPS_VERSION`, without `webFetchTyped` below `TYPED_LINKS_VERSION`, and without `titleFrom`
 * below `TITLES_VERSION`. `dropped` names
 * what was left out (for the log).
 */
export function startForPeer<T extends Record<string, unknown>>(start: T, version: number): { start: T; dropped: string[] } {
  const out: Record<string, unknown> = { ...start }
  const dropped: string[] = []
  const drop = (key: string) => {
    if (out[key] !== undefined) dropped.push(key)
    delete out[key]
  }
  if (version < BRAND_SKILLS_VERSION) drop('brandSkills')
  if (version < HELPERS_VERSION) for (const k of HELPER_START_KEYS) drop(k)
  if (version < TITLES_VERSION) drop('titleFrom')
  if (version < SKILL_CAPS_VERSION && Array.isArray(out.brandSkills)) {
    const all = (out.brandSkills as { name: string; description: string; body: string }[]).toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const kept: typeof all = []
    let bytes = 0
    for (const s of all) {
      // UTF-16 units, as a v5 runner counts (`body.length`): its 12,000 is not 12,000 code points (an emoji is two units).
      if (s.body.length > SKILLS_V5_BODY_MAX) continue
      const b = brandSkillBytes(s)
      if (kept.length >= SKILLS_V5_SKILLS_MAX || bytes + b > SKILLS_V5_BYTES_MAX) break
      kept.push(s)
      bytes += b
    }
    if (kept.length < all.length) dropped.push('brandSkills (over v5 caps)')
    out.brandSkills = kept
  }
  const caps = out.fileCaps
  if (version < ANSWER_BYTES_VERSION && typeof caps === 'object' && caps !== null && 'maxAnswerBytes' in caps) {
    const { maxAnswerBytes, ...rest } = caps as Record<string, unknown>
    out.fileCaps = rest
    if (maxAnswerBytes !== undefined) dropped.push('fileCaps.maxAnswerBytes')
  }
  if (version < TYPED_LINKS_VERSION) drop('webFetchTyped')
  if (version < SPEED_VERSION) for (const k of ['auditLate', 'storeDelta', 'keepSession', 'live']) drop(k)
  if (version < TOOL_STAMP_VERSION) drop('toolStamp')
  if (version < NO_FILES_VERSION) drop('noFiles')
  return { start: out as T, dropped }
}

/** An audit entry as a Worker speaking `version` may get it: without `agentId` and `inputSha256` below `HELPERS_VERSION`. */
export function auditEntryForPeer<T extends Record<string, unknown>>(entry: T, version: number): T {
  if (version >= HELPERS_VERSION) return entry
  const out: Record<string, unknown> = { ...entry }
  for (const k of HELPER_AUDIT_KEYS) delete out[k]
  return out as T
}
/** Every request to the runner (except the discovery routes `/protocol` and `/health`) carries this header. */
export const PROTOCOL_HEADER = 'x-inhouse-protocol'
/**
 * On `POST /runs`: the deferred calls of the session whose question was closed unanswered (tool use ids, URI-encoded, comma-separated).
 * The run's CLI loads the transcript without them, or it would run them again. A header, so a runner that doesn't know it ignores it: no version gate.
 */
export const DROP_CALLS_HEADER = 'x-inhouse-drop-calls'

/** `GET /protocol`. */
export const ProtocolInfo = z.strictObject({
  version: z.int().nonnegative(),
  accepted: z.array(z.int().nonnegative()).min(1),
})
export type ProtocolInfo = z.infer<typeof ProtocolInfo>

/**
 * True when a request's protocol header names a version this side accepts. Canonical decimals only (`1`, not `01` or
 * `+1`); a missing or unreadable header is false.
 */
export function acceptsVersion(header: string | null | undefined, accepted: readonly number[] = ACCEPTED_VERSIONS): boolean {
  if (header == null || !/^(0|[1-9]\d{0,5})$/.test(header)) return false
  return accepted.includes(Number(header))
}

/**
 * The version to speak with a peer: the highest version both sides accept, or null when there's none.
 * The Worker calls this with the runner's `GET /protocol` answer.
 */
export function negotiateVersion(peer: ProtocolInfo, ours: readonly number[] = ACCEPTED_VERSIONS): number | null {
  const shared = peer.accepted.filter((v) => ours.includes(v))
  return shared.length === 0 ? null : Math.max(...shared)
}

const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
/** The SDK takes session ids as UUIDs. */
const SessionId = z.uuid()
const Hostname = z.string().regex(HOSTNAME)

/** Caps on the files a run saves from `outputs/`, and the budget for bringing the chat's files back at its start. */
export const FileCaps = z.strictObject({
  maxFileBytes: z.int().positive(),
  maxFilesPerTurn: z.int().positive(),
  /** The total bytes of one answer's saved files. Optional so a run start without it still parses (older fixtures); the Worker enforces it either way. */
  maxAnswerBytes: z.int().positive().optional(),
  /** The automatic restore budget: bytes of the chat's files the runner brings into the work folder at a run's start (a per-run count in the runner, not a server limit). */
  maxRestoreBytes: z.int().nonnegative(),
  /** Allowed content types, as detected from magic bytes (e.g. `application/pdf`). */
  allowedTypes: z.array(z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/)).max(64),
})
export type FileCaps = z.infer<typeof FileCaps>

export const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])

/** The prompt cap, in characters. */
export const PROMPT_MAX_CHARS = 200_000
/** The system prompt cap, in UTF-8 bytes. */
export const SYSTEM_PROMPT_MAX_BYTES = 64 * 1024
/** The cap on a structured-output JSON Schema (`RunStart.outputFormat.schema`), as JSON bytes. */
export const OUTPUT_SCHEMA_MAX_BYTES = 16 * 1024
/** The cap on a run's structured output (`finished.structuredOutput`), as JSON bytes; over it the run fails `structured_output`. */
export const STRUCTURED_OUTPUT_MAX_BYTES = 64 * 1024
/** Within the caps for structured output: at most `maxBytes` as JSON and `STRUCTURED_MAX_DEPTH` deep. Never throws. */
export function structuredWithinCaps(value: unknown, maxBytes: number): boolean {
  return jsonDepth(value) <= STRUCTURED_MAX_DEPTH && jsonBytes(value) <= maxBytes
}

/**
 * Structured output (the Agent SDK's `outputFormat`): the run's answer is a JSON value matching `schema` (JSON Schema
 * draft-07, as the SDK validates it), returned by the SDK's `StructuredOutput` tool.
 */
export const OutputFormat = z.strictObject({
  type: z.literal('json_schema'),
  schema: z
    .record(z.string(), z.unknown())
    .refine((v) => structuredWithinCaps(v, OUTPUT_SCHEMA_MAX_BYTES), { message: `schema over ${OUTPUT_SCHEMA_MAX_BYTES} bytes or ${STRUCTURED_MAX_DEPTH} levels deep` }),
})
export type OutputFormat = z.infer<typeof OutputFormat>
/** The most attachments one run start names. */
export const ATTACHMENTS_MAX = 10
/**
 * The runner's cap on a `POST /runs` body, in bytes. JSON can escape one prompt character as six bytes (`\u0000`), so
 * the cap fits a prompt at its cap written that way, plus every other field at its own cap (checked in wire.test.ts).
 * 3 MiB: a run's skills may total 384 KiB, which JSON writes as 768 KiB at most, and that on top of the
 * rest at their caps went past 2 MiB (2.49 MB measured). Real starts are a few KB; this is only the ceiling.
 */
export const RUN_START_MAX_BYTES = 3 * 1024 * 1024

const utf8 = new TextEncoder()

const Model = z.string().regex(/^[A-Za-z0-9._:@/-]{1,128}$/)
const FilePath = z.string().max(1024)

/**
 * What a resume expects the store to hold (the Worker's last checkpoint for the chat): at least `mainEntries` entries in
 * the main transcript (subagent transcripts don't count) and, when `lastUuid` isn't null, uuid `lastUuid` on entry
 * `lastUuidIndex` (the last entry that has a uuid; uuids are optional, so with none only the length is checked).
 */
export const ResumeExpect = z
  .strictObject({ mainEntries: z.int().min(1), lastUuid: z.string().min(1).max(256).nullable(), lastUuidIndex: z.int().nonnegative().nullable() })
  .superRefine(checkLastUuid)
export type ResumeExpect = z.infer<typeof ResumeExpect>

/** `lastUuid` and `lastUuidIndex` are both null or both set, and the index is inside `mainEntries`. */
function checkLastUuid(v: { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }, ctx: z.RefinementCtx) {
  if ((v.lastUuid === null) !== (v.lastUuidIndex === null)) ctx.addIssue({ code: 'custom', path: ['lastUuidIndex'], message: 'lastUuid and lastUuidIndex are both null or both set' })
  if (v.lastUuidIndex !== null && v.lastUuidIndex >= v.mainEntries) ctx.addIssue({ code: 'custom', path: ['lastUuidIndex'], message: 'lastUuidIndex is past mainEntries' })
}

/** The helpers' names. The runner owns each one's tool list (`guards/agents.ts`); the server can't widen it. */
export const HELPER_NAMES = ['researcher', 'analyst'] as const
export type HelperName = (typeof HELPER_NAMES)[number]
/**
 * The caps on one helper's words, in UTF-8 bytes. With no control character but a newline or tab, JSON writes each byte
 * at most twice over, so both helpers at their caps add under 19 KiB to a start, which keeps a start at every field's cap
 * under `RUN_START_MAX_BYTES` (wire.test.ts).
 */
export const HELPER_DESCRIPTION_MAX_BYTES = 512
export const HELPER_PROMPT_MAX_BYTES = 4 * 1024
// eslint-disable-next-line no-control-regex
const HELPER_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/
const helperText = (max: number) =>
  z.string().min(1).refine((t) => utf8.encode(t).length <= max && !HELPER_CONTROL.test(t), { message: `over ${max} bytes, or a control character` })

/** One helper as the server defines it: its words only. No tools and no model: the runner owns those. */
export const HelperDef = z.strictObject({
  description: helperText(HELPER_DESCRIPTION_MAX_BYTES),
  prompt: helperText(HELPER_PROMPT_MAX_BYTES),
})
export type HelperDef = z.infer<typeof HelperDef>

/** `RunStart.agents`: both helpers, exactly these two names. */
export const HelperAgents = z.strictObject({ researcher: HelperDef, analyst: HelperDef })
export type HelperAgents = z.infer<typeof HelperAgents>

/** The fields of a `POST /runs` body; `RunStart` adds the cross-field rules. */
export const RunStartFields = z.strictObject({
  runId: Id,
  chatId: Id,
  sessionId: SessionId,
  /** false on a session's first run (`sessionId`), true after (`resume`). */
  resume: z.boolean(),
  /** `""` resumes after a deferred tool call's answer, so it's allowed only with `resume: true`. */
  prompt: z.string().max(PROMPT_MAX_CHARS),
  model: Model,
  /** The engine's background (Haiku-class) model; subagents use `model`. */
  sideModel: Model,
  /** Set by the Worker (the brand's agent instructions and the house prompt). */
  systemPrompt: z.string().refine((p) => utf8.encode(p).length <= SYSTEM_PROMPT_MAX_BYTES, { message: `system prompt over ${SYSTEM_PROMPT_MAX_BYTES} bytes` }),
  /**
   * This turn's attachments, paths under `inputs/`: restored first; the Worker names them in the prompt. Each is a name
   * the files route can carry (`badFileName`: no empty, `.` or `..` segment, `#`, `\`, control character, segment over
   * 255 UTF-8 bytes or unpaired surrogate, so not `inputs/` alone), and none twice. The 1,024-character cap is the whole
   * path's: a path that long has several segments.
   */
  attachments: z
    .array(FilePath.startsWith('inputs/').refine((p) => !badFileName(p), { message: 'a name the files route cannot carry' }))
    .max(ATTACHMENTS_MAX)
    .refine((a) => new Set(a).size === a.length, { message: 'an attachment named twice' }),
  /** Required (non-null) when `resume`, null on a session's first run. */
  expect: ResumeExpect.nullable(),
  effort: Effort,
  maxTurns: z.int().min(1).max(500),
  maxBudgetUsd: z.number().positive().max(1000),
  runToken: z.string().regex(/^[\x21-\x7e]{16,512}$/),
  /**
   * WebFetch's reach. A list: only those hosts; `[]`: none. `null`: any public
   * host (the runner still refuses IP literals, local names and its own host); the Worker never sends it
   * (an empty `t:webfetch` is `[]`), and its egress refuses every host not on the brand's list whatever the runner got.
   */
  webFetchDomains: z.array(Hostname).max(200).nullable(),
  /**
   * Optional (`TYPED_LINKS_VERSION`): the exact links the person typed in this turn's own message (typed-links.ts),
   * each written as `typedLinkKey` writes it, which WebFetch may read once in this turn though their site isn't listed.
   * Only with a list (`webFetchDomains` not null), never empty; absent is none. The Worker picks them from the message
   * text alone and its egress lets each through once, for a live turn that typed it, whatever the runner was sent.
   */
  webFetchTyped: z.array(z.string().max(TYPED_LINK_MAX_CHARS).refine((v) => typedLinkKey(v) === v, { message: 'not a link as typedLinkKey writes it' }))
    .min(1).max(TYPED_LINKS_MAX).refine((a) => new Set(a).size === a.length, { message: 'a link named twice' }).optional(),
  /**
   * Optional (v2, additive): the engine's WebSearch tool. The runner offers it only when this is `true`; absent
   * (an older Worker) or `false` is off. The Worker's model route also refuses a web search request on a brand
   * whose `t:websearch` isn't on, whatever the runner sent.
   */
  webSearch: z.boolean().optional(),
  fileCaps: FileCaps,
  /**
   * Optional (v2, additive): the run answers with structured output. The runner gives the SDK the format and lets its
   * `StructuredOutput` tool through only then; the answer comes back as `finished.structuredOutput`.
   */
  outputFormat: OutputFormat.optional(),
  /**
   * Optional (v3): the brand's own skills (shared/protocol/brand-skills.ts). The root runner writes them, root-owned and
   * read-only, as a plugin beside ours before the session starts; the guards add each one to the session's skills.
   */
  brandSkills: BrandSkillFiles.optional(),
  /**
   * Optional (additive like `webSearch`): the two helpers the turn may start. Absent: the Agent tool has
   * nothing to start (built-in agents and forks are off). The Worker sends it only to a runner at `HELPERS_VERSION` or
   * above, and only when helpers are on, so an older runner image still accepts every start.
   */
  agents: HelperAgents.optional(),
  /** Optional: the model `researcher` runs on; `analyst` inherits `model`. Sent with `agents`. */
  subagentModel: Model.optional(),
  /**
   * Optional: the `actions` MCP server (the write tools) is present only when this is `true`. Absent or
   * `false` is off. Sent only when the brand has an enabled operation.
   */
  actions: z.boolean().optional(),
  /**
   * Optional (`TITLES_VERSION`): a new chat's first message, which the runner names in a few words with the run's
   * `sideModel` (a `title` event). The Worker sends it only on the first turn of a person's chat.
   */
  titleFrom: z.string().min(1).max(TITLE_FROM_MAX_CHARS).optional(),
  /**
   * Optional (`SPEED_VERSION`): this Worker keeps the turn's audit route open until `released` (its `AUDIT_BACKGROUND`
   * switch), so the runner may send the entries of calls that can't propose a write in the background and flush them
   * after the session's end. Absent: each entry is stored before its call goes, whatever the runner's own switch says.
   */
  auditLate: z.literal(true).optional(),
  /**
   * Optional (`SPEED_VERSION`): this Worker's store answers a delta load (`StoreLoad.delta`; its `STORE_DELTA_CHECK`
   * switch), so the run's checkpoint may read only the parts written since its start's load. Absent: the full check.
   */
  storeDelta: z.literal(true).optional(),
  /**
   * Optional (`SPEED_VERSION`): this Worker's `SESSION_KEEP` switch is on, so the runner may keep the chat's session
   * process after this turn and take it for the next (with its own switch on too). Absent: no process is kept or taken,
   * and a kept one meets the start ended. Read per start, so the Worker's switch turns keeping off on the next message.
   */
  keepSession: z.literal(true).optional(),
  /**
   * Optional (`SPEED_VERSION`): this Worker's `STREAM_LIVE` switch is on, so the run may open its live lane (with the
   * runner's own switch on too). Absent: no live frames are made. Read per start, like `keepSession`.
   */
  live: z.literal(true).optional(),
  /**
   * Optional (`TOOL_STAMP_VERSION`): a hash of what the turn's tool servers list (BrandAgent's copy of the hub's
   * answers, the brand's operations, the switched-off connections and this Worker's version). A kept process whose last
   * turn had the same stamp takes the turn without reading its lists again; absent or different, they are read.
   */
  toolStamp: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** Optional (`NO_FILES_VERSION`): the chat held no file (saved or being saved) when the run was placed, so the runner
   * skips listing them and clears only `inputs/` and `outputs/`. Absent: it lists them. Never beside an attachment. */
  noFiles: z.literal(true).optional(),
})

/**
 * Cross-field rules shared by `RunStart` and the runner's run config (the same fields less the token). `agents` and
 * `subagentModel` come together or not at all: `researcher` has no model without one, and a model with no helpers is a
 * mistake.
 */
export function checkRunStart(v: { prompt: string; resume: boolean; expect: unknown; agents?: unknown; subagentModel?: unknown; webFetchDomains: unknown; webFetchTyped?: unknown; attachments: readonly unknown[]; noFiles?: true }, ctx: z.RefinementCtx) {
  if (v.prompt === '' && !v.resume) ctx.addIssue({ code: 'custom', path: ['prompt'], message: 'an empty prompt is only for a resume' })
  if (v.resume && v.expect === null) ctx.addIssue({ code: 'custom', path: ['expect'], message: 'a resume carries expect' })
  if (!v.resume && v.expect !== null) ctx.addIssue({ code: 'custom', path: ['expect'], message: "a session's first run has no expect" })
  if ((v.agents === undefined) !== (v.subagentModel === undefined)) ctx.addIssue({ code: 'custom', path: ['subagentModel'], message: 'agents and subagentModel come together' })
  if (v.webFetchTyped !== undefined && v.webFetchDomains === null) ctx.addIssue({ code: 'custom', path: ['webFetchTyped'], message: 'typed links come only with a list' })
  if (v.noFiles === true && v.attachments.length > 0) ctx.addIssue({ code: 'custom', path: ['noFiles'], message: 'an attachment is one of the chat\'s files' })
}

/** `POST /runs` body. The run token is accepted here and nowhere else. */
export const RunStart = RunStartFields.superRefine(checkRunStart)
export type RunStart = z.infer<typeof RunStart>

/**
 * `POST /runs` answers `202 RunAdmission` once the runner admitted the run; its events then go to the egress
 * (`PushBatch`), never on this answer.
 */
export const RunAdmission = z.strictObject({ accepted: z.literal(true) })
export type RunAdmission = z.infer<typeof RunAdmission>

/**
 * The refusals of `POST /runs` the Worker routes on, each with its status (`RUN_REFUSAL_STATUS`): the uid pool is full
 * or the chat's folder is parked (503: try another runner, or never), the chat or this run id is live here (409: a
 * definite non-admission). Other refusals (a bad body, a stopping runner, a wrong version) are an `ErrorBody`.
 */
export const RunRefusalCode = z.enum(['session_pool_exhausted', 'session_folder_parked', 'chat_live', 'run_live'])
export type RunRefusalCode = z.infer<typeof RunRefusalCode>
export const RunRefusal = z.strictObject({ error: RunRefusalCode })
export type RunRefusal = z.infer<typeof RunRefusal>
export const RUN_REFUSAL_STATUS: Readonly<Record<RunRefusalCode, 409 | 503>> = {
  session_pool_exhausted: 503,
  session_folder_parked: 503,
  chat_live: 409,
  run_live: 409,
}

/** The largest SDK message passed through whole in an `sdk` event; a bigger one arrives as a stub with `truncated`. */
export const SDK_MESSAGE_MAX_BYTES = 256 * 1024

/**
 * `files`: the chat's files couldn't be brought into the work folder, so the run didn't start its query.
 * `structured_output`: the run was asked for structured output and has none it can give (the SDK ran out of retries,
 * the run ended without one, or it is over `STRUCTURED_OUTPUT_MAX_BYTES` or `STRUCTURED_MAX_DEPTH`). A result the SDK
 * already gave wins over a stop that races it: such a run ends `structured_output` (or `finished`), not `stopped`, so
 * the Worker must not assume a stop always yields `stopped`.
 */
export const FailureReason = z.enum(['session_crashed', 'protocol', 'store', 'files', 'interrupted', 'stopped', 'timeout', 'sdk_error', 'structured_output'])
export type FailureReason = z.infer<typeof FailureReason>

/**
 * `bad_name`: a name the files route can't carry (a `#` or `\`, a `.` or `..` segment, a control character, a segment
 * over 255 UTF-8 bytes, an unpaired surrogate).
 */
export const FileRefusalReason = z.enum(['too_large', 'too_many', 'type_not_allowed', 'save_failed', 'bad_name'])

/** Caps on the open shapes a session sends, as JSON bytes. An event over one fails the parse (`protocol`). */
export const DEFERRED_INPUT_MAX_BYTES = 64 * 1024
export const USAGE_MAX_BYTES = 32 * 1024

/** The size of a value as JSON, in UTF-8 bytes; Infinity for a value JSON can't encode. */
export function jsonBytes(value: unknown): number {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? 0 : utf8.encode(text).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * JSON with every object's keys sorted and `undefined` dropped (arrays keep their order, an `undefined` item is `null`).
 * The one canonical form both sides hash: the runner for `AuditEntry.inputSha256`, the egress when it admits a proposal,
 * and the Worker's submit payload hash.
 */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonicalJson(x))).join(',')}]`
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`).join(',')}}`
}

/**
 * `AuditEntry.inputSha256`: the SHA-256 of a tool call input's `canonicalJson` (UTF-8), lower-case hex. A missing input
 * throws: `canonicalJson(undefined)` isn't JSON, and hashing it would quietly match nothing (callers pass `{}`).
 */
export async function auditInputSha256(input: unknown): Promise<string> {
  if (input === undefined) throw new Error('auditInputSha256: no tool input (pass {} for a call without arguments)')
  const digest = await crypto.subtle.digest('SHA-256', utf8.encode(canonicalJson(input)))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** The cap on an audit entry's `input`, as JSON bytes. */
export const AUDIT_INPUT_MAX_BYTES = 16 * 1024

/**
 * One entry of the blocking audit log (R2's hook builds them). The session sends it to the root, which posts it to the
 * egress's `/audit/` (`AuditPost`) and acks the hook only on its 204; the hook's call goes ahead only on that ack. The
 * entry also goes out as an `audit` run event, for the trace.
 */
export const AuditEntry = z.strictObject({
  /** The hook event, e.g. `PreToolUse`. */
  hook: z.string().regex(/^[A-Za-z]{1,64}$/),
  toolName: z.string().max(256),
  toolUseId: z.string().max(256).optional(),
  /** What the hook decided, e.g. `allow`, `deny`, `defer`. */
  decision: z.string().max(64),
  input: z.unknown().refine((i) => jsonBytes(i) <= AUDIT_INPUT_MAX_BYTES, { message: `input over ${AUDIT_INPUT_MAX_BYTES} bytes` }),
  /**
   * Optional (`HELPERS_VERSION`): the helper that made the call (the hook input's `agent_id`), or null for the main agent. Sent
   * together with `inputSha256`, so absent never means "the main agent": an entry with neither proves nothing about who
   * made the call, and the server never admits a write or an ask on it.
   */
  agentId: z.string().min(1).max(256).nullable().optional(),
  /**
   * Optional (`HELPERS_VERSION`): `auditInputSha256(tool_input)`, the SHA-256 of the `canonicalJson` of the hook's raw
   * `tool_input`, lower-case hex. Never of this entry's wrapped or cut `input` (`{ cut, value }`): the egress hashes the
   * raw call, so a hash of the wrapper would match nothing and every write would be refused.
   */
  inputSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).superRefine((e, ctx) => {
  if ((e.agentId === undefined) !== (e.inputSha256 === undefined)) ctx.addIssue({ code: 'custom', path: ['agentId'], message: 'agentId and inputSha256 come together' })
})
export type AuditEntry = z.infer<typeof AuditEntry>

const Usage = z.record(z.string(), z.unknown()).refine((u) => jsonBytes(u) <= USAGE_MAX_BYTES, { message: `usage over ${USAGE_MAX_BYTES} bytes` })

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/)
/** The most pages a preview's count may say (a deck of more is still converted; the panel shows its first 50). */
export const PREVIEW_PAGES_MAX = 10_000

/**
 * The store's state after a run: what the next resume's `expect` is built from. `mainEntries: 0` (with `lastUuid` and
 * `lastUuidIndex` both null) means the store holds no main transcript for the session: the Worker keeps the session
 * `none` (a fresh sessionId on the next turn), never `resumable`. A resume's `expect` starts at 1 for that reason.
 */
const CheckpointState = z.strictObject({ mainEntries: z.int().nonnegative(), lastUuid: z.string().min(1).max(256).nullable(), lastUuidIndex: z.int().nonnegative().nullable() })

/**
 * An `sdk` event before the root runner caps its message: what a session sends the root on the local channel. The root
 * caps it (`capSdkMessage`) before it goes on the wire as a `RunEventBody`.
 */
export const SdkEventUncapped = z.strictObject({ type: z.literal('sdk'), message: z.record(z.string(), z.unknown()), truncated: z.boolean() })

/** A terminal event as a Worker speaking `version` may get it: without `timing` below `SPEED_VERSION`. */
export function terminalForPeer<T extends { timing?: unknown }>(event: T, version: number): T {
  if (version >= SPEED_VERSION || event.timing === undefined) return event
  const { timing: _, ...rest } = event
  return rest as T
}

/** A run event without its envelope. The root runner stamps `runId` and `seq`. */
export const RunEventBody = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('started'), sessionId: SessionId, resume: z.boolean() }),
  SdkEventUncapped.extend({
    /**
     * The SDK message as data, at most `SDK_MESSAGE_MAX_BYTES` as JSON (the runner's cap, measured the same way). When
     * `truncated`, only `type`, `subtype` and `bytes` are kept, plus a `user` message's `toolResults` (each
     * `tool_result`'s id and error flag).
     */
    message: SdkEventUncapped.shape.message.refine((m) => jsonBytes(m) <= SDK_MESSAGE_MAX_BYTES, { message: `message over ${SDK_MESSAGE_MAX_BYTES} bytes` }),
  }),
  /** `sha256`: the saved bytes' SHA-256, lower-case hex (the PUT's `x-inhouse-sha256`); the Worker confirms by it. */
  /** `parts` (from `PARTS_VERSION`): a workbook's sheets or a PDF's pages, absent when the runner couldn't tell. */
  z.strictObject({ type: z.literal('file_saved'), path: FilePath, bytes: z.int().nonnegative(), contentType: z.string().max(128), sha256: Sha256, parts: z.int().positive().max(FILE_PARTS_MAX).optional() }),
  z.strictObject({ type: z.literal('file_refused'), path: FilePath, reason: FileRefusalReason, bytes: z.int().nonnegative().optional() }),
  /**
   * A saved deck's PDF preview (from `PREVIEWS_VERSION`), after its `file_saved`: `sha256` is the deck's, so the Worker
   * finds the deck this run saved; `pages` is the PDF's page count once the egress kept it (a files-route PUT with
   * `x-inhouse-preview-of`), or null when no preview could be made (the card then offers the download alone).
   */
  z.strictObject({ type: z.literal('file_preview'), path: FilePath, sha256: Sha256, pages: z.int().positive().max(PREVIEW_PAGES_MAX).nullable() }),
  /**
   * A short name for the chat (from `TITLES_VERSION`), only for a start that carried `titleFrom`: the side model's
   * answer, cut to the cap. Untrusted words: the Worker cleans them before it keeps any.
   */
  z.strictObject({ type: z.literal('title'), text: z.string().min(1).max(TITLE_TEXT_MAX_CHARS) }),
  /** The refusals past the first 50 of a run, counted rather than sent one by one. */
  z.strictObject({ type: z.literal('file_refused_more'), count: z.int().positive() }),
  /**
   * The chat's files, brought into the work folder at the run's start (`inputs/` and `outputs/`), up to
   * `maxRestoreBytes`; `leftOut` names the ones over the cap (the agent is told too, when the run has a prompt).
   */
  z.strictObject({ type: z.literal('files_restored'), restored: z.int().nonnegative(), bytes: z.int().nonnegative(), leftOut: z.array(FilePath).max(1000) }),
  /** A blocking audit entry. Written before the session's hook is acked, so it's on the stream before the call runs. */
  z.strictObject({ type: z.literal('audit'), entry: AuditEntry }),
  /**
   * The store couldn't be brought to hold every entry of this run (the repair failed). No `checkpoint` follows: the
   * Worker must not mark the chat waiting on this run's transcript.
   */
  z.strictObject({ type: z.literal('mirror_error'), message: z.string().max(2000) }),
  /**
   * The run's lone call was deferred (it waits for an answer). Sent before the run's files are saved and before its
   * `checkpoint`, so it says nothing about the transcript: the Worker marks the chat waiting on the call only once the
   * run's `checkpoint` has come too, never on `deferred` alone. With `mirror_error` instead of
   * `checkpoint`, the chat is not marked waiting.
   */
  z.strictObject({
    type: z.literal('deferred'),
    toolUseId: z.string().max(256),
    toolName: z.string().max(256),
    input: z.unknown().refine((i) => jsonBytes(i) <= DEFERRED_INPUT_MAX_BYTES, { message: `input over ${DEFERRED_INPUT_MAX_BYTES} bytes` }),
  }),
  /**
   * The store confirmed every batch of this run. `mainEntries` is the store's **total** main-transcript length after
   * this run (subagent transcripts don't count), `lastUuid` the uuid of the last of them that has one and
   * `lastUuidIndex` its index (both null when none has one): the next resume's `expect`. `runEntries` is this run's own
   * count, for the log. The only event the Worker marks a chat waiting on (with an earlier `deferred`): never
   * `deferred` by itself. `mainEntries: 0` (a first run that wrote no main transcript) leaves the session `none`, never
   * `resumable`: the next turn starts a fresh session.
   */
  z.strictObject({ type: z.literal('checkpoint'), ...CheckpointState.shape, runEntries: z.int().nonnegative() }).superRefine(checkLastUuid),
  /** Sent when nothing else happened for 30 s, so the Worker sees the run alive through a silent tool call. */
  z.strictObject({ type: z.literal('heartbeat') }),
  /**
   * The last event of every run, on every exit path: the session process exited, its store flush finished and the
   * runner freed the chat. `checkpoint` is the run's checkpoint result (as in `checkpoint`), or null when there's none
   * (no checkpoint was taken, or it failed), with `mainEntries: 0` meaning as there that the session stays `none`, never
   * `resumable`; `queryRan` is false when the run ended before its query started (a stop
   * during the file restore or before the query), so there's no transcript to keep.
   */
  z.strictObject({ type: z.literal('released'), checkpoint: CheckpointState.superRefine(checkLastUuid).nullable(), queryRan: z.boolean() }),
  z.strictObject({
    type: z.literal('finished'),
    subtype: z.string().max(64),
    isError: z.boolean(),
    numTurns: z.int().nonnegative(),
    costUsd: z.number().nonnegative(),
    usage: Usage,
    /** The run's structured output (only when `RunStart.outputFormat` was set), validated by the SDK against its schema. */
    structuredOutput: z
      .unknown()
      .refine((v) => structuredWithinCaps(v, STRUCTURED_OUTPUT_MAX_BYTES), { message: `structured output over ${STRUCTURED_OUTPUT_MAX_BYTES} bytes or ${STRUCTURED_MAX_DEPTH} levels deep` })
      .optional(),
    /** Optional (`SPEED_VERSION`): the run's timing, sent once, on its terminal event. */
    timing: RunTiming.optional(),
  }),
  z.strictObject({ type: z.literal('failed'), reason: FailureReason, message: z.string().max(2000), timing: RunTiming.optional() }),
])
export type RunEventBody = z.infer<typeof RunEventBody>

const RunEventEnvelope = z.strictObject({ runId: Id, seq: z.int().nonnegative() })

/** A run event: the body plus `runId` and `seq` (from 0 per run, no gaps). */
export type RunEvent = z.infer<typeof RunEventEnvelope> & RunEventBody

/** Exactly one per run. `released` follows it (after the session's exit and store flush). */
export const TERMINAL_EVENTS: ReadonlySet<RunEventBody['type']> = new Set(['finished', 'failed'])

/** Parses a run event (envelope and body, both strict); throws on anything else. */
export function parseRunEvent(raw: unknown): RunEvent {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('run event is not an object')
  const { runId, seq, ...body } = raw as Record<string, unknown>
  return { ...RunEventEnvelope.parse({ runId, seq }), ...RunEventBody.parse(body) }
}

export function encodeRunEvent(event: RunEvent): string {
  return `${JSON.stringify(event)}\n`
}

/** The most events in one push. */
export const PUSH_BATCH_MAX_EVENTS = 200
/**
 * The root's buffer of unacked events per run, as the sum of each event's JSON bytes (with its `runId` and `seq`); a
 * full buffer pauses reading the session. A batch is taken from the buffer, so its events never sum past this.
 */
export const PUSH_BUFFER_MAX_BYTES = 2 * 1024 * 1024
/**
 * The cap on a `POST /events/` body (the byte check before the parse): the events at `PUSH_BUFFER_MAX_BYTES` plus the
 * batch's own JSON around them, at most 288 bytes: `{"turnId":"` (11), a 64-byte id, `","events":[` (12), `]}` (2) and
 * a comma between each of `PUSH_BATCH_MAX_EVENTS` events (199). Checked in wire.test.ts.
 */
export const PUSH_BATCH_MAX_BYTES = PUSH_BUFFER_MAX_BYTES + 11 + 64 + 12 + 2 + (PUSH_BATCH_MAX_EVENTS - 1)

/**
 * `POST /events/` body (the root runner, with the run's token): a run's next events, `seq` consecutive, every one of
 * the run `turnId`. One batch in flight per run: the next goes only after this one's `PushAck`; a failed one is sent
 * again unchanged.
 */
export const PushBatch = z
  .strictObject({ turnId: Id, events: z.array(z.unknown()).min(1).max(PUSH_BATCH_MAX_EVENTS) })
  .transform((b, ctx) => {
    const events: RunEvent[] = []
    for (const [i, raw] of b.events.entries()) {
      try {
        events.push(parseRunEvent(raw))
      } catch (e) {
        ctx.addIssue({ code: 'custom', path: ['events', i], message: e instanceof Error ? e.message : 'not a run event' })
        return z.NEVER
      }
    }
    for (const [i, e] of events.entries()) {
      if (e.runId !== b.turnId) ctx.addIssue({ code: 'custom', path: ['events', i, 'runId'], message: 'an event of another run' })
      if (i > 0 && e.seq !== events[i - 1]!.seq + 1) ctx.addIssue({ code: 'custom', path: ['events', i, 'seq'], message: 'seq not consecutive' })
    }
    return { turnId: b.turnId, events }
  })
export type PushBatch = z.output<typeof PushBatch>

/**
 * `POST /events/` 200 answer. `ackSeq`: the highest seq the Worker holds for the run (a batch at or below it was a
 * resend). `stop`: the Worker fenced the run; the runner stops it and keeps pushing its `checkpoint`, `mirror_error`,
 * terminal event and `released`. A 410 (the run has ended at the Worker) drops the batch.
 */
export const PushAck = z.strictObject({ ackSeq: z.int().nonnegative(), stop: z.boolean() })
export type PushAck = z.infer<typeof PushAck>

/**
 * Live frames (`SPEED_VERSION`, the `STREAM_LIVE` switch): the main agent's words as the model writes them and the run's
 * state, on a lane of their own (`POST /events/live`, the run's token), never stored or given a seq, never thinking text.
 * `after`: the last stored event's seq when the frame was made (the BrandAgent keeps that order on every socket). `block`:
 * the turn's text blocks, numbered from 0 at their first words; `offset`: UTF-16 units into it. None below `SPEED_VERSION`.
 */
export const LiveState = z.enum(['starting', 'thinking', 'writing'])
/** The most characters in one text frame: a longer delta goes as several (JSON writes a unit as at most 6 bytes). */
export const LIVE_TEXT_MAX_CHARS = 2000
export const LiveWireFrame = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), block: z.int().nonnegative(), offset: z.int().nonnegative(), text: z.string().min(1).max(LIVE_TEXT_MAX_CHARS), after: z.int().nonnegative() }),
  z.strictObject({ kind: z.literal('state'), state: LiveState, after: z.int().nonnegative() }),
])
export type LiveWireFrame = z.infer<typeof LiveWireFrame>
/** A live batch's cap, its whole JSON body in UTF-8 bytes (the egress refuses a bigger one before it parses). */
export const LIVE_BATCH_MAX_BYTES = 16 * 1024
export const LIVE_PATH = '/events/live'
/** `POST /events/live` body: one run's frames, in the order they were made. */
export const LiveBatch = z.strictObject({ turnId: Id, frames: z.array(LiveWireFrame).min(1).max(LIVE_BATCH_MAX_BYTES / 32) })
export type LiveBatch = z.infer<typeof LiveBatch>
/** The 200 answer. `followed`: some socket follows the run live; false, the root pauses its live sends. */
export const LiveAck = z.strictObject({ followed: z.boolean() }); export type LiveAck = z.infer<typeof LiveAck>

/**
 * `POST /audit/` body (the root runner, with the run's token): one blocking audit entry, `n` counting from 0 per run.
 * The session's hook is acked only on the Worker's 204; anything else (or 10 s without an answer) denies the call.
 */
export const AuditPost = z.strictObject({ turnId: Id, n: z.int().nonnegative(), entry: AuditEntry })
export type AuditPost = z.infer<typeof AuditPost>

/**
 * `GET /runs/:runId` answer. `lastSeq`: the last event seq the root stamped; `ackedSeq`: the last the egress acked
 * (null before the first). `unknown`: the root doesn't know the run (never admitted, or released and forgotten), with
 * both null.
 */
export const RunStatus = z
  .strictObject({
    state: z.enum(['admitted', 'running', 'ending', 'released', 'unknown']),
    lastSeq: z.int().nonnegative().nullable(),
    ackedSeq: z.int().nonnegative().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.state === 'unknown' && (v.lastSeq !== null || v.ackedSeq !== null)) ctx.addIssue({ code: 'custom', path: ['state'], message: 'an unknown run has no seqs' })
    if (v.ackedSeq !== null && (v.lastSeq === null || v.ackedSeq > v.lastSeq)) ctx.addIssue({ code: 'custom', path: ['ackedSeq'], message: 'acked past the last seq' })
  })
export type RunStatus = z.infer<typeof RunStatus>

// ---- The loopback proxy's files routes (the session calls them; the Worker's egress serves them, scoped to the run's
// chat by its token). Paths are relative to the proxy's `/files/`. The store routes are in store.ts.

/**
 * `GET /files/` -> the chat's files (attachments under `inputs/`, saved outputs under `outputs/`), restore order first.
 * `GET /files/<path>` gives one file's bytes; `PUT /files/<path>` saves one (`content-type` as detected from its magic
 * bytes). `<path>` is the file's path with every segment `encodeURIComponent`-encoded. `sha256`: ../files/probe.ts.
 */
export const FileListing = z.strictObject({ files: z.array(z.strictObject({ path: FilePath, bytes: z.int().nonnegative(), sha256: Sha256.optional().catch(undefined) })).max(10_000) })
export type FileListing = z.infer<typeof FileListing>

/** `GET /health`. Memory comes from `/proc/meminfo` and `process.memoryUsage()`, not the cgroup files. */
export const Health = z.strictObject({
  ok: z.boolean(),
  protocol: z.int().nonnegative(),
  live: z.int().nonnegative(),
  /** Session users a failed cleanup took out of the runner's pool. Optional: a runner from before the guards omits it. */
  quarantinedUsers: z.int().nonnegative().optional(),
  memory: z.strictObject({
    totalBytes: z.int().nonnegative().nullable(),
    availableBytes: z.int().nonnegative().nullable(),
    rssBytes: z.int().nonnegative(),
    heapUsedBytes: z.int().nonnegative(),
  }),
})
export type Health = z.infer<typeof Health>

/** Error body for every non-2xx answer. `version` is set on 426. */
export const ErrorBody = z.strictObject({ error: z.string().max(2000), version: z.int().nonnegative().optional() })
export type ErrorBody = z.infer<typeof ErrorBody>
