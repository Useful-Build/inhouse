// `read()`: the read-only snapshot of everything the UI reads besides AgentState.
import { z } from 'zod'
import { ImageRefusalSchema } from './images.ts'
import { AgentMetaSchema } from './meta.ts'
import { ProblemSchema } from './problem.ts'
import { TodayCanSchema, TodayFixedSchema, TodayFixSchema, TodaySceneSchema, TodaySummarySchema } from './today.ts'
import { ToolsDataSchema } from './tools.ts'
import { RoutineDefSchema } from './routine.ts'
import { SkillDefSchema, SkillSuggestionSchema } from './skill.ts'
import { UsageDataSchema } from './usage.ts'
import { PeopleDataSchema } from './people.ts'
import { MemoryDataSchema } from './memory.ts'
import { ActivityLineSchema } from './activity.ts'
import { AuditLineSchema } from './audit.ts'
import { ModelModeSchema } from './model.ts'
import { ChatDataSchema } from './chat.ts'
import { LibraryPlaceSchema } from './library.ts'
import { InstantSchema, ResourceKeySchema, ResourceStatusSchema } from './common.ts'

/**
 * Read-only snapshot of everything the UI reads besides AgentState: sample data in the mock,
 * data from the Worker in phase 2. A real client caches it and calls `subscribe` listeners on change.
 */
export const AgentDataSchema = z.object({
  /** `loading` until the agent's data has arrived: lists are empty then. The mock is `loading` only in the Loading scenario. */
  status: z.enum(['loading', 'ready']),
  meta: AgentMetaSchema,
  problems: z.array(ProblemSchema),
  /** Today's numbers for a quiet day (`TodaySummarySchema`): null when there are none to show (the product, until build 2). */
  todaySummary: TodaySummarySchema.nullable(),
  /** What Today's scenes and New Task's cards read beside the cards (`TodaySceneSchema`): nothing to show until read. */
  todayScene: TodaySceneSchema,
  /**
   * When the store check last ran and runs next, the cards a later check of today found first (and when), and the ones a
   * later check moved to Now (route 57's `check`, `newAt` and `escalatedIds`). Nothing known until read.
   */
  todayCheck: z.object({
    lastAt: InstantSchema.nullable(), nextAt: InstantSchema.nullable(),
    newAt: z.record(z.string(), InstantSchema), escalatedIds: z.array(z.string()),
  }),
  /** The fixes started from Today's cards (route 57's `fixes`, `fixed` and `can`): the open ones and what each card's button can do, by card id, and the ones that closed in the last day. */
  todayFixes: z.object({ open: z.record(z.string(), TodayFixSchema), closed: z.array(TodayFixedSchema), can: z.record(z.string(), TodayCanSchema) }),
  tools: ToolsDataSchema,
  routines: z.array(RoutineDefSchema),
  /** The deleted ones, newest delete first, when the client keeps them apart (the real one). Missing: they stay in `routines`, marked in `routinesDeleted` (the demo). */
  deletedRoutines: z.array(RoutineDefSchema).optional(),
  skills: z.array(SkillDefSchema),
  skillSuggestions: z.array(SkillSuggestionSchema),
  /** The heading over `skillSuggestions` ("Ideas for Shopify brands"). Missing: "Ideas for you". */
  skillSuggestionsTitle: z.string().optional(),
  usage: UsageDataSchema,
  /** Usage by month for the month picker, newest first. The first one is `usage`. */
  usageMonths: z.array(UsageDataSchema),
  people: PeopleDataSchema,
  memory: MemoryDataSchema,
  /** The audit log pages loaded so far, newest first. `more.audit` says whether `loadMore('audit')` has another page. */
  auditLog: z.array(AuditLineSchema),
  /** The fixed lines of Activity. Today's approvals and handled jobs come from state. */
  activity: z.object({ today: z.array(ActivityLineSchema), earlier: z.array(ActivityLineSchema) }),
  /** Whether an image provider is set up (route 9's `imagesReady`). Missing: not known (not read yet, an older server, the demo), so nothing says it can't run. */
  imagesReady: z.boolean().optional(),
  /** Why the image provider turned down the last picture tried (route 9's `imageRefusal`). Missing: nothing is known to be wrong. */
  imageRefusal: ImageRefusalSchema.optional(),
  /** How many pictures the brand made today (route 9's `imagesToday`). Missing: not known (not read yet, an older server). */
  imagesToday: z.number().int().min(0).optional(),
  models: z.array(ModelModeSchema),
  defaultModel: z.string(),
  chat: ChatDataSchema,
  library: z.object({ places: z.array(LibraryPlaceSchema) }),
  /** Whether `loadMore` has another page of a list. */
  more: z.object({ audit: z.boolean(), members: z.boolean(), chats: z.boolean(), activity: z.boolean() }),
  /** Where each resource stands (C3). `status` above stays for the Loading scenario. */
  resources: z.record(ResourceKeySchema, ResourceStatusSchema),
  /** Help and guides, from the account menu. */
  help: z.array(z.object({ icon: z.string(), title: z.string(), text: z.string() })),
})
export type AgentData = z.infer<typeof AgentDataSchema>
