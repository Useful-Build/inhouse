// The tools the agent reads, the channels it posts to and the tool catalog.
import { z } from 'zod'
import { InstantSchema, StageIndexSchema } from './common.ts'
import { AttachmentSchema } from './chat.ts'
import { CeilingRowSchema } from './ceiling.ts'
import { LOGO_KEYS } from '../logo-keys.ts'
import { TOOL_CATEGORIES } from '../tool-category.ts'
import { CONNECT_REASON_CODES } from '../connect-reasons.ts'
import { ConnectionIdSchema, ConnectionPathSchema, ConnectionStateSchema } from './connections.ts'

/**
 * A tool connected by address, as its page
 * reads it. `state`: the hub's word ("Sign in again", "Needs a new key"). `changed`: how many of its confirmed tools
 * are hidden because they changed ("Tools changed").
 */
export const ToolConnectionDetailSchema = z.object({
  id: ConnectionIdSchema,
  state: ConnectionStateSchema,
  path: ConnectionPathSchema,
  trusted: z.boolean(),
  changed: z.number().int().min(0),
  /** The reader's own personal connection ("Only you"): only their runs use it. Absent: everyone's. */
  personal: z.literal(true).optional(),
  /**
   * The vendor logo its exact address earns (a file in `public/logos`). Absent for an unknown address: the page shows
   * initials. A key this build doesn't know (a newer server) reads as absent rather than failing the whole Tools answer,
   * because the logo is cosmetic and an older client must keep listing the connection.
   */
  logo: z.enum(LOGO_KEYS).optional().catch(undefined),
  /**
   * The tool's own icon, fetched by the hub (its icon's hash, the address `GET /api/tools/connections/:id/icon/:hash`
   * serves it at). Only when there's no `logo`: the bundled logo wins. Absent: none yet or none found, and the page shows
   * initials. Cosmetic like the logo: a shape this build can't read is absent.
   */
  icon: z.string().regex(/^[0-9a-f]{16}$/).optional().catch(undefined),
  /**
   * Why its last try failed, from the hub's recorded failure: a reason from the fixed list where one fits, `other` where none
   * does. Absent: no failure recorded. Cosmetic like the logo: a code a newer server adds reads as absent here.
   */
  lastError: z.enum([...CONNECT_REASON_CODES, 'other']).optional().catch(undefined),
  /** A server refused a call for want of a scope: the next sign-in asks it ("Sign in again to allow this"). Absent: none. */
  stepUp: z.literal(true).optional().catch(undefined),
  /** When a read last succeeded. Absent: never read, or not recorded. */
  lastRead: InstantSchema.optional().catch(undefined),
  /**
   * Its tools are left out of the agent's list: they hold more ids, emails or order numbers than the leak check reads at
   * once. Absent: offered. Cosmetic like `stepUp`: a shape this build can't read is absent.
   */
  leftOut: z.literal(true).optional().catch(undefined),
  /** Inhouse builds its connector, so its tools change with an Inhouse release and checking them again finds nothing. Absent: connected by address, or an older server. */
  built: z.literal(true).optional().catch(undefined),
})
export type ToolConnectionDetail = z.infer<typeof ToolConnectionDetailSchema>

/** Where the Connectors list files a tool. Absent, or a kind only a newer server knows: with the tools nobody filed. */
const category = z.enum(TOOL_CATEGORIES).optional().catch(undefined)

export const ToolDetailSchema = z.object({
  name: z.string(),
  desc: z.string(),
  category,
  progress: z.boolean().optional(),
  /** Questions to try on its page. Empty for a connection by address the catalog doesn't know. */
  ex: z.array(z.string()),
  read: z.string(),
  draft: z.string(),
  run: z.string(),
  conn: z.string(),
  site: z.string(),
  /** When an Admin connected it. Missing while it is being connected. */
  since: InstantSchema.optional(),
  /** A tool being connected: when it goes live. */
  liveBy: InstantSchema.optional(),
  /** The hub's account id (`shopify:store`, a connection's `mcp:<slug>`). The client sends this, never the connector key, to the pause and disconnect routes. */
  accountId: z.string().optional(),
  /** The member id of who connected it. */
  connectedBy: z.string().optional(),
  /** An Admin can disconnect it here (a connection; a tool set up in the deployment's config can't be). */
  canDisconnect: z.boolean().optional(),
  /** The last disconnect couldn't revoke the tool's access at its source: the team removes the app there too. */
  revokeFailed: z.boolean().optional(),
  /** An Admin paused it: still connected, not read. */
  paused: z.boolean().optional(),
  /** The member id of who paused it, from the latest tools.pause audit line while it is paused. */
  pausedBy: z.string().optional(),
  /** When they paused it, from the same audit line. Absent: no pause line records it (an older server). */
  pausedAt: InstantSchema.optional(),
  /** Its first login failed and it was never connected (so it isn't in `connected`): when, from the hub's error. */
  loginFailedAt: InstantSchema.optional(),
  /**
   * A write operation on this tool is enabled for the brand (`permission_ceiling`), so the agent may ask to
   * act on it. The product's tool page offers drafting only then.
   */
  acts: z.boolean().optional(),
  /** A tool connected by address (absent for a built-in tool). */
  connection: ToolConnectionDetailSchema.optional(),
})
export type ToolDetail = z.infer<typeof ToolDetailSchema>

export const CatalogToolSchema = z.object({
  k: z.string(), name: z.string(), desc: z.string(), category, need: StageIndexSchema.optional(),
  /** The hub's account id, on a tool an Admin can connect here. The client sends it to the connect route. */
  accountId: z.string().optional(),
})
export type CatalogTool = z.infer<typeof CatalogToolSchema>

/** A channel the team hears from the agent on (Slack): not a tool it reads. Decision D6. */
export const ToolChannelSchema = z.object({
  key: z.string(),
  name: z.string(),
  /** What it's for, as one line. */
  desc: z.string(),
  /** The stage it starts at: shown as included from that stage below it. */
  need: StageIndexSchema,
  /** When it was connected. */
  since: InstantSchema,
  site: z.string(),
  /** Where it reaches the team ("#ops"). */
  channel: z.string().optional(),
  /** Who can ask the agent there. */
  ask: z.string().optional(),
})
export type ToolChannel = z.infer<typeof ToolChannelSchema>

/** A connected tool the agent can't read now: its login failed (`disconnected`) at `since`. */
export const ToolConnectionSchema = z.object({ status: z.literal('disconnected'), since: InstantSchema })

/** A tool an Admin is setting up: when it should connect, counted in the brand's days from today. */
export const ToolSetupSchema = z.object({ due: z.enum(['today', 'tomorrow', 'this-week']) })
export type ToolSetup = z.infer<typeof ToolSetupSchema>

export const ToolsDataSchema = z.object({
  /**
   * The tools Inhouse agent reads, in display order. Empty only before the brand's first tool is live: the UI reads an
   * empty list on a ready agent as day one. A tool whose login fails stays listed and is reported in `connection`.
   */
  connected: z.array(z.string()),
  /** Connected channels the team hears from the agent on (Slack, from Act): not tools it reads. Decision D6. */
  channels: z.array(ToolChannelSchema),
  beingConnected: z.array(z.string()),
  /** Sample records the composer's "An order, product or customer" item attaches (the first one). None: the item is hidden. */
  attachExamples: z.array(AttachmentSchema.extend({ sources: z.array(z.string()), label: z.string().optional() })).optional(),
  /** When the agent last read each tool, by key; `default` for every tool not listed. */
  lastRead: z.intersection(z.record(z.string(), InstantSchema), z.object({ default: InstantSchema })),
  catalog: z.array(CatalogToolSchema),
  details: z.record(z.string(), ToolDetailSchema),
  /** Connected tools the agent can't read now, by key, with since when. A tool not listed reads as `connected` says. */
  connection: z.record(z.string(), ToolConnectionSchema),
  /**
   * Before the first tool is live: the tools being set up, by key, each with when it should connect.
   * Every key is in `beingConnected`, which gives their order. Empty once the agent has a tool to read.
   */
  setup: z.record(z.string(), ToolSetupSchema),
  /** How many of `connected` the morning check has read so far: all of them once the agent's data is ready. */
  readDone: z.number().int().nonnegative(),
  /**
   * The tools connected by address couldn't be read just now (the page lists the built-in tools only and
   * says so plainly). Absent when they were read.
   */
  connectionsUnreadable: z.literal(true).optional(),
})
export type ToolsData = z.infer<typeof ToolsDataSchema>

/** Route D's body: `PUT /api/tools/:accountId/paused`. A boolean set, so a repeat changes nothing. */
export const ToolPausedInputSchema = z.object({ paused: z.boolean() }).strict()
/** Route D's answer: the state after the change. */
export const ToolPausedResultSchema = z.object({ paused: z.boolean() })

/** Route E's answer. `revoked: false`: the tool's access wasn't revoked at its source (the team removes the app there). */
export const ToolDisconnectResultSchema = z.object({ revoked: z.boolean() })

/**
 * One read the agent has in a built-in tool. Always on, with no switch and no limit, but for one kind: a read marked
 * `customerDetails` names a customer in its answer, and an Admin can block those for the brand (the `t:customer_details`
 * setting, which the page reads and writes as any brand switch).
 */
export const ToolReadSchema = z.object({ key: z.string(), title: z.string(), text: z.string(), customerDetails: z.literal(true).optional() })
export type ToolRead = z.infer<typeof ToolReadSchema>

/**
 * `GET /api/tools/shopify/tools`: what the agent does in Shopify, for the tool's page. `reads`: the pack's reads. `writes`:
 * the pack's operations on the ceiling, each with its row or, while it has none, off with the suggested values (the same
 * rows as `GET /api/ceiling`, whose limits stay an Admin's to change). A Member reads both. `can.edit`: this viewer may
 * switch a write (route 151); display only, the PUT checks again.
 */
export const ToolListSchema = z.object({
  reads: z.array(ToolReadSchema),
  writes: z.array(CeilingRowSchema),
  can: z.object({ edit: z.boolean() }),
})
export type ToolList = z.infer<typeof ToolListSchema>
