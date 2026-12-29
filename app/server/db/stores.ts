// The D1 stores (`AuthStores` and the members and settings routes' own), made once per request from the Worker's
// env (server/api.ts `ApiParts.stores`). Every method takes data and returns data: none hands out a statement, a
// batch or a sub-store (the store contract in server/routes.ts), so the stores close cleanly after an access refusal.
import type { AuthStores, MemberDirectory } from '../auth/stores.ts'
import { AuditKeyMissingError } from './audit.ts'
import type { AuditHook } from './audit.ts'
import { auditReader } from './audit-read.ts'
import type { AuditReader } from './audit-read.ts'
import { memberStore } from './members.ts'
import type { MemberStore } from './members.ts'
import { photoStore } from './photos.ts'
import type { PhotoStore, PhotoStoreDeps } from './photos.ts'
import { all, first, stmt } from './sql.ts'
import { settingStore } from './settings.ts'
import type { SettingStore } from './settings.ts'
// Slots, one per owner, each in the owner's own file.
import { chatStore } from './chats.ts'
import type { ChatStore } from './chats.ts'

import { fileStore } from '../files-io/store.ts'
import type { FileStore } from '../files-io/store.ts'

import { dictationModelStore, type DictationModelStore } from '../dictation/model.ts'
import { dictationStore } from '../dictation/store.ts'
import type { DictationStore } from '../dictation/store.ts'

import { usageStore } from '../usage/store.ts'
import type { UsageStore } from '../usage/store.ts'

import { memoryNotices } from '../mcp/tools/memory/notices.ts'
import type { MemoryNotices } from '../mcp/tools/memory/notices.ts'
import { memoryStore } from '../mcp/tools/memory/store.ts'
import type { MemoryStore } from '../mcp/tools/memory/store.ts'

// Slots, one per owner.
import { activityReader } from '../activity/read.ts'
import type { ActivityReader } from '../activity/read.ts'
import { noticeReader } from '../notices/read.ts'
import type { NoticeReader } from '../notices/read.ts'
import { libraryStore } from '../files/store.ts'
import type { LibraryStore } from '../files/store.ts'

import { resultsStore } from '../results/store.ts'
import type { ResultsStore } from '../results/store.ts'
import { todayStore } from '../today/store.ts'
import { checkRuleStore } from '../today/rules-store.ts'
import type { CheckRuleStore } from '../today/rules-store.ts'
import type { TodayHub, TodayStore } from '../today/store.ts'
import { brandAgent } from '../do/brand-agent/client.ts'

import { routineStore } from '../routines/store.ts'
import { dataHealth } from '../ops/signals/data.ts'
import type { KeyedBucket } from './r2-keys.ts'
import type { DataHealth } from '../ops/signals/data.ts'
import type { RoutineStore } from '../routines/store.ts'
import { connectorAccountStore } from './connector-accounts.ts'
import type { ConnectorAccountStore } from './connector-accounts.ts'
import { notifyChannelStore } from '../notify-slack/channels.ts'
import type { NotifyChannelStore } from '../notify-slack/channels.ts'
import { slackStore } from '../slack/store.ts'
import type { SlackStore } from '../slack/store.ts'
import { brandSkillStore } from '../brand-skills/store.ts'
import type { BrandSkillStore } from '../brand-skills/store.ts'
// The data export's slot.
import { dataExportStore } from '../data-access/store.ts'
import type { DataExportStore } from '../data-access/store.ts'

// The privacy requests' slot.
import { privacyRequestStore } from '../packs/stores.ts'
import type { PrivacyRequestStore } from '../packs/stores.ts'

// The permissions' slot.
import { permissionStore } from '../permissions/grants.ts'
import type { PermissionStore } from '../permissions/grants.ts'

// The outbox's slot.
import { outboxStore } from '../outbox/store.ts'
import type { OutboxApiStore } from '../outbox/store.ts'
// The questions' slot.
import { questionStore } from '../questions/store.ts'
import type { QuestionStore } from '../questions/store.ts'
// The Inhouse ceiling's page (routes 150 and 151).
import { ceilingStore } from '../api/ceiling-store.ts'
import type { CeilingStore } from '../api/ceiling-store.ts'
// The copy of the tools connected by address (routes 70, 161 to 163 and 171).
import { toolConnectionStore } from './tool-connections.ts'
import type { ToolConnectionStore } from './tool-connections.ts'

export interface Stores extends AuthStores {
  members: MemberDirectory & MemberStore
  audit: AuditReader
  settings: SettingStore
  photos: PhotoStore
  /** What the health route's signals read (server/ops/signals/core.ts). */
  health: {
    /** Throws when D1 can't answer `SELECT 1`. */
    ping(): Promise<void>
    /** The names of every migration applied (wrangler's `d1_migrations`), without `.sql`, in no particular order. */
    appliedMigrations(): Promise<string[]>
  }

  // Slots, one per owner (blank-line separated: each owner edits only its own line and its own file).
  /** Chats and their messages. */
  chats: ChatStore

  /** Chat files. */
  files: FileStore

  /** Usage, the cap and the audit copy. */
  usage: UsageStore

  /** Memory. */
  memory: MemoryStore
  /** The bells for team facts that wait on an admin. */
  memoryNotices: MemoryNotices

  /** Activity's lines and the bell's notices and read state (the writers are `recordActivity` and `addNotice`). */
  activity: ActivityReader
  notices: NoticeReader

  /** Today's read and the set-aside write. */
  today: TodayStore
  results: ResultsStore
  /** The team's rules for the store check (routes 191 to 193). */
  checkRules: CheckRuleStore

  /** Routes 33 and 52 to 56, and the routines signal's read. */
  routines: RoutineStore

  /** The Library's uploads, marks and listed files. */
  library: LibraryStore
  /** Connector accounts, the Tools page's lifecycle record. */
  connectors: ConnectorAccountStore
  /** The Slack channels listed for notices. */
  notify: NotifyChannelStore
  /** Inhouse in Slack: its settings, channels and each person's link. */
  slack: SlackStore

  /** What the data jobs' health signals read (server/ops/signals/data.ts). */
  dataHealth: DataHealth
  /** Shopify's privacy requests: route 94's close and the `privacy_requests` signal (the webhooks write their own). */
  privacyRequests: PrivacyRequestStore

  /** The brand's own skills (routes 79, 84 and 85, the `skill_save` tool and each run's start). */
  brandSkills: BrandSkillStore

  /** Data and access's Export everything (route 95), the brand export as one streamed download. */
  dataExport: DataExportStore

  /** A person's "Always allow" permissions (routes 110 and 111). */
  permissions: PermissionStore

  /** The outbox's cards and a person's answers and resolve (routes 120 to 124). */
  outbox: OutboxApiStore
  /** Questions the agent asked (routes 140 and 141). */
  questions: QuestionStore
  /** The Inhouse ceiling, "What the agent can do" (routes 150 and 151). */
  ceiling: CeilingStore
  /** The copy of the tools connected by address (routes 70, 161 to 163 and 171; the sync). */
  toolConnections: ToolConnectionStore
  /** Dictation: the member's rate limit and usage seconds (route 173). */
  dictation: DictationStore
  dictationModel: DictationModelStore
}

/** What the stores read from the Worker's env. `AUDIT_HASH_KEY` is a secret on the product Worker (a var in the test build). */
export interface StoresEnv {
  DB: D1Database
  /** The R2 bucket of photos (wrangler config `FILES`); the health signals list it (backups, the deletion log). */
  FILES: PhotoStoreDeps['files'] & Pick<KeyedBucket, 'list'>
  /** Cloudflare Images, for the Library's small pictures. Absent: its cards and rows draw the originals. */
  IMAGES?: ImagesBinding
  AUDIT_HASH_KEY?: string
  /** The hub's read and connect sides, for a running store check's sources on Today. Absent: the store's sources alone. */
  HUB?: unknown
  HUB_CONNECT?: unknown
  /** The BrandAgent, for what an open fix's task is doing (Today). */
  BRAND_AGENT?: Env['BRAND_AGENT']
}

/**
 * The stores over this env's D1. Throws when `AUDIT_HASH_KEY` is unset, so a Worker without it answers 503 instead of
 * logging a value it can't redact. `hook` and `testing` are for tests only (`hook` swaps every audit statement;
 * `testing.beforePhotoBatch` runs between a photo's R2 put and its D1 batch, `testing.afterPhotoBatch` right after it).
 */
export function openStores(env: StoresEnv, hook?: AuditHook, testing: { beforePhotoBatch?: () => Promise<void>; afterPhotoBatch?: () => Promise<void> } = {}): Stores {
  const hashKey = env.AUDIT_HASH_KEY
  if (!hashKey) throw new AuditKeyMissingError()
  const db = env.DB
  const members = memberStore({ db, hook })
  return {
    members,
    audit: auditReader({ db }),
    settings: settingStore({ db, hashKey, members, hook }),
    photos: photoStore({ db, files: env.FILES, hook, beforeBatch: testing.beforePhotoBatch, afterBatch: testing.afterPhotoBatch }),
    health: {
      async ping() {
        if ((await first<{ one: number }>(db, stmt('SELECT 1 AS one')))?.one !== 1) throw new Error('D1 did not answer SELECT 1')
      },
      async appliedMigrations() {
        return (await all<{ name: string }>(db, stmt('SELECT name FROM d1_migrations'))).map(r => r.name.replace(/\.sql$/, ''))
      },
    },

    // Slots, one per owner.
    chats: chatStore({ db }),

    files: fileStore({ db, bucket: env.FILES }),

    usage: usageStore({ db }),

    memory: memoryStore({ db }),
    memoryNotices: memoryNotices({ db }),

    // Slots.
    activity: activityReader({ db }),
    notices: noticeReader({ db }),

    results: resultsStore({ db }),
    checkRules: checkRuleStore({ db, hook }),
    today: todayStore({ db, hook, ...(env.HUB && env.HUB_CONNECT ? { hub: { tools: env.HUB as TodayHub['tools'], connections: env.HUB_CONNECT as TodayHub['connections'], accounts: env.HUB_CONNECT as NonNullable<TodayHub['accounts']> } } : {}), ...(env.BRAND_AGENT ? { tasks: brandAgent({ BRAND_AGENT: env.BRAND_AGENT }) } : {}) }),

    routines: routineStore({ db }),

    library: libraryStore({ db, bucket: env.FILES, images: env.IMAGES }),
    connectors: connectorAccountStore({ db, hook }),
    notify: notifyChannelStore({ db, hook }),
    slack: slackStore({ db }),

    // The health signals' slot.
    dataHealth: dataHealth({ db, bucket: env.FILES }),
    privacyRequests: privacyRequestStore(db),

    brandSkills: brandSkillStore({ db }),

    dataExport: dataExportStore({ db, bucket: env.FILES }),

    permissions: permissionStore({ db, hook }),

    outbox: outboxStore({ db, hook }),
    questions: questionStore({ db }),
    ceiling: ceilingStore({ db, hook }),
    toolConnections: toolConnectionStore({ db, hook }),
    dictation: dictationStore({ db }),
    dictationModel: dictationModelStore({ bucket: env.FILES }),
  }
}
