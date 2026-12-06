// The D1 stores (`AuthStores` and the members and settings routes' own), made once per request from the Worker's
// env (server/api.ts `ApiParts.stores`). Every method takes data and returns data: none hands out a statement, a
// batch or a sub-store (the store contract in server/routes.ts), so the stores close cleanly after an access refusal.
import type { AuditSink, AuthStores, GrantStore, MemberDirectory } from '../auth/stores.ts'
import { AuditKeyMissingError, auditInsert } from './audit.ts'
import type { AuditHook } from './audit.ts'
import { auditReader } from './audit-read.ts'
import type { AuditReader } from './audit-read.ts'
import { grantStore } from './grants.ts'
import type { GrantStoreImpl } from './grants.ts'
import { memberStore } from './members.ts'
import type { MemberStore } from './members.ts'
import { photoStore } from './photos.ts'
import type { PhotoStore, PhotoStoreDeps } from './photos.ts'
import { all, first, runBatch, stmt } from './sql.ts'
import { settingStore } from './settings.ts'
import type { SettingStore } from './settings.ts'
// Slots, one per owner, each in the owner's own file.
import { chatStore } from './chats.ts'
import type { ChatStore } from './chats.ts'

import { fileStore } from '../files-io/store.ts'
import type { FileStore } from '../files-io/store.ts'

import { dictationStore } from '../dictation/store.ts'
import type { DictationStore } from '../dictation/store.ts'

import { usageStore } from '../usage/store.ts'
import type { UsageStore } from '../usage/store.ts'

import { memoryStore } from '../mcp/tools/memory/store.ts'
import type { MemoryStore } from '../mcp/tools/memory/store.ts'

// Slots, one per owner.
import { activityReader } from '../activity/read.ts'
import type { ActivityReader } from '../activity/read.ts'
import { noticeReader } from '../notices/read.ts'
import type { NoticeReader } from '../notices/read.ts'
import { libraryStore } from '../files/store.ts'
import type { LibraryStore } from '../files/store.ts'

import { todayStore } from '../today/store.ts'
import type { TodayStore } from '../today/store.ts'

import { routineStore } from '../routines/store.ts'
import { dataHealth } from '../ops/signals/data.ts'
import type { KeyedBucket } from './r2-keys.ts'
import type { DataHealth } from '../ops/signals/data.ts'
import type { RoutineStore } from '../routines/store.ts'
import { connectorAccountStore } from './connector-accounts.ts'
import type { ConnectorAccountStore } from './connector-accounts.ts'
import { notifyChannelStore } from '../notify-slack/channels.ts'
import type { NotifyChannelStore } from '../notify-slack/channels.ts'
import { teamRequestStore } from '../team-requests/store.ts'
import type { TeamRequestStore } from '../team-requests/store.ts'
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
  grants: GrantStore & GrantStoreImpl
  audit: AuditSink & AuditReader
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

  /** Activity's lines and the bell's notices and read state (the writers are `recordActivity` and `addNotice`). */
  activity: ActivityReader
  notices: NoticeReader

  /** Today's read and the set-aside write. */
  today: TodayStore

  /** Routes 33 and 52 to 56, and the routines signal's read. */
  routines: RoutineStore

  /** The Library's uploads, marks and listed files. */
  library: LibraryStore
  /** Connector accounts, the Tools page's lifecycle record. */
  connectors: ConnectorAccountStore
  /** The Slack channels listed for notices. */
  notify: NotifyChannelStore

  /** What the data jobs' health signals read (server/ops/signals/data.ts). */
  dataHealth: DataHealth
  /** Shopify's privacy requests: route 94's close and the `privacy_requests` signal (the webhooks write their own). */
  privacyRequests: PrivacyRequestStore
  /** Requests to the Inhouse team (routes 80 to 83 and the `team_request_*` tools). */
  teamRequests: TeamRequestStore

  /** The brand's own skills (routes 79, 84 and 85, the `skill_save` tool and each run's start). */
  brandSkills: BrandSkillStore

  /** Data and access's Export everything (route 95), the brand export as one streamed download. */
  dataExport: DataExportStore

  /** A person's "Always allow" permissions (routes 110 and 111). */
  permissions: PermissionStore

  /** The outbox's cards and a person's answers, Undo and resolve (routes 120 to 124). */
  outbox: OutboxApiStore
  /** Questions the agent asked (routes 140 and 141). */
  questions: QuestionStore
  /** The Inhouse ceiling, "What the agent can do" (routes 150 and 151). */
  ceiling: CeilingStore
  /** The copy of the tools connected by address (routes 70, 161 to 163 and 171; the sync). */
  toolConnections: ToolConnectionStore
  /** Dictation: the member's rate limit and usage seconds (route 173). */
  dictation: DictationStore
}

/** What the stores read from the Worker's env. `AUDIT_HASH_KEY` is a secret on the product Worker (a var in the test build). */
export interface StoresEnv {
  DB: D1Database
  /** The R2 bucket of photos (wrangler config `FILES`); the health signals list it (backups, the deletion log). */
  FILES: PhotoStoreDeps['files'] & Pick<KeyedBucket, 'list'>
  AUDIT_HASH_KEY?: string
  /** The test build's switch (`'1'` there); the ceiling's store reads it to know whether editing is on. */
  INHOUSE_TEST_BUILD?: string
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
  const audit: AuditSink & AuditReader = {
    ...auditReader({ db }),
    async supportAccess(principal, at) {
      if (!principal.grant) throw new Error('supportAccess: no live grant')
      const line = auditInsert({
        atMs: at.nowMs,
        actorId: principal.memberId,
        // The schema checks the pair (GET with a read route, PUT or POST with a write route Inhouse may use) and throws otherwise.
        args: { action: 'support.access', grantId: principal.grant.id, method: at.method as 'GET' | 'PUT' | 'POST', route: at.route as '/api/members' },
        target: { kind: 'grant', id: principal.grant.id },
        requestId: principal.requestId,
      }, null)
      await runBatch(db, [hook ? hook(line) : line])
    },
  }
  return {
    members,
    grants: grantStore({ db, hook }),
    audit,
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

    // Slots.
    activity: activityReader({ db }),
    notices: noticeReader({ db }),

    today: todayStore({ db, hook }),

    routines: routineStore({ db }),

    library: libraryStore({ db, bucket: env.FILES }),
    connectors: connectorAccountStore({ db, hook }),
    notify: notifyChannelStore({ db, hook }),

    // The health signals' slot.
    dataHealth: dataHealth({ db, bucket: env.FILES }),
    privacyRequests: privacyRequestStore(db),
    teamRequests: teamRequestStore({ db }),

    brandSkills: brandSkillStore({ db }),

    dataExport: dataExportStore({ db, bucket: env.FILES }),

    permissions: permissionStore({ db, hook }),

    outbox: outboxStore({ db, hook }),
    questions: questionStore({ db }),
    ceiling: ceilingStore({ db, hook, env }),
    toolConnections: toolConnectionStore({ db, hook }),
    dictation: dictationStore({ db }),
  }
}
