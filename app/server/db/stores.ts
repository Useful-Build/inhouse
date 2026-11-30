// The D1 stores (W1's `AuthStores` and the members and settings routes' own), made once per request from the Worker's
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
// P3's slots (p3-design section 12): one per owner, each in the owner's own file.
import { chatStore } from './chats.ts'
import type { ChatStore } from './chats.ts'

import { fileStore } from '../files-io/store.ts'
import type { FileStore } from '../files-io/store.ts'

import { usageStore } from '../usage/store.ts'
import type { UsageStore } from '../usage/store.ts'

import { memoryStore } from '../mcp/tools/memory/store.ts'
import type { MemoryStore } from '../mcp/tools/memory/store.ts'

// P4's slots, one per owner.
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
// P8a D's slot.
import { dataExportStore } from '../data-access/store.ts'
import type { DataExportStore } from '../data-access/store.ts'

// P8a F2's slot.
import { privacyRequestStore } from '../webhooks/shopify-privacy/store.ts'
import type { PrivacyRequestStore } from '../webhooks/shopify-privacy/store.ts'

// Stage 1 M2-A's slot.
import { permissionStore } from '../permissions/grants.ts'
import type { PermissionStore } from '../permissions/grants.ts'

// Stage 1 M2-B's slot.
import { outboxStore } from '../outbox/store.ts'
import type { OutboxApiStore } from '../outbox/store.ts'
// Stage 1 M2-Q's slot.
import { questionStore } from '../questions/store.ts'
import type { QuestionStore } from '../questions/store.ts'
// Stage 1 M3-C: the Inhouse ceiling's page (routes 150 and 151).
import { ceilingStore } from '../api/ceiling-store.ts'
import type { CeilingStore } from '../api/ceiling-store.ts'
// Stage 1 M4-R2: the copy of the tools connected by address (routes 70, 161 to 163 and 171).
import { toolConnectionStore } from './tool-connections.ts'
import type { ToolConnectionStore } from './tool-connections.ts'
// Stage 1 M5-S: Proactive mode's switch, budget, quiet hours and brief time (routes 180 and 181).
import { proactiveStore } from '../proactive/store.ts'
import type { ProactiveStore } from '../proactive/store.ts'
// Stage 1 M5-K: the public Slack channels background work may read (routes 189 and 190).
import { proactiveSlackStore } from '../proactive/slack-scope.ts'
import type { ProactiveSlackStore } from '../proactive/slack-scope.ts'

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

  // P3's slots, one per owner (blank-line separated: each owner edits only its own line and its own file).
  /** W1 (p3-w1.md): chats and their messages. */
  chats: ChatStore

  /** W3 (p3-w3.md): chat files. */
  files: FileStore

  /** W4 (p3-w4.md): usage, the cap and the audit copy. */
  usage: UsageStore

  /** W6 (p3-w6.md): memory. */
  memory: MemoryStore

  /** P4 W4 (p4-w4.md): Activity's lines and the bell's notices and read state (the writers are `recordActivity` and `addNotice`). */
  activity: ActivityReader
  notices: NoticeReader

  /** P4 W3 (p4-w3.md section 5): Today's read and the set-aside write. */
  today: TodayStore

  /** P4 W2 (p4-w2.md sections 9 to 11): routes 33 and 52 to 56, and the routines signal's read. */
  routines: RoutineStore

  /** P4 W5 (p4-w5.md): the Library's uploads, marks and listed files. */
  library: LibraryStore
  /** P5 W1 (p5-w1.md section 9): connector accounts, the Tools page's lifecycle record. */
  connectors: ConnectorAccountStore
  /** P5 W4 (p5-w4.md section 10): the Slack channels listed for notices. */
  notify: NotifyChannelStore

  /** P8 C1: what the data jobs' health signals read (server/ops/signals/data.ts). */
  dataHealth: DataHealth
  /** P8a F2: Shopify's privacy requests: route 94's close and the `privacy_requests` signal (the webhooks write their own). */
  privacyRequests: PrivacyRequestStore
  /** P6a W3: requests to the Inhouse team (routes 80 to 83 and the `team_request_*` tools). */
  teamRequests: TeamRequestStore

  /** P6a brand skills: the brand's own skills (routes 79, 84 and 85, the `skill_save` tool and each run's start). */
  brandSkills: BrandSkillStore

  /** P8a D: Data and access's Export everything (route 95), C1's brand export as one streamed download. */
  dataExport: DataExportStore

  /** Stage 1 M2-A: a person's "Always allow" permissions (routes 110 and 111). */
  permissions: PermissionStore

  /** Stage 1 M2-B: the outbox's cards and a person's answers, Undo and resolve (routes 120 to 124). */
  outbox: OutboxApiStore
  /** Stage 1 M2-Q: questions the agent asked (routes 140 and 141). */
  questions: QuestionStore
  /** Stage 1 M3-C: the Inhouse ceiling, "What the agent can do" (routes 150 and 151). */
  ceiling: CeilingStore
  /** Stage 1 M4-R2: the copy of the tools connected by address (routes 70, 161 to 163 and 171; the sync). */
  toolConnections: ToolConnectionStore
  /** Stage 1 M5-S: Proactive mode's switch, budget, quiet hours and brief time (routes 180 and 181). */
  proactive: ProactiveStore
  /** Stage 1 M5-K: the public Slack channels background work may read (routes 189 and 190). */
  proactiveSlack: ProactiveSlackStore
}

/** What the stores read from the Worker's env. `AUDIT_HASH_KEY` is a secret on the product Worker (a var in the test build). */
export interface StoresEnv {
  DB: D1Database
  /** The R2 bucket of photos (wrangler config `FILES`); P8 C1's health signals list it (backups, the deletion log). */
  FILES: PhotoStoreDeps['files'] & Pick<KeyedBucket, 'list'>
  AUDIT_HASH_KEY?: string
  /** Stage 1 M3-C: the test build's switch (`'1'` there); the ceiling's store reads it to know whether editing is on. */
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
        args: { action: 'support.access', grantId: principal.grant.id, method: at.method as 'GET' | 'PUT' | 'POST' | 'DELETE', route: at.route as '/api/members' },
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

    // P3's slots, one per owner.
    chats: chatStore({ db }),

    files: fileStore({ db, bucket: env.FILES }),

    usage: usageStore({ db }),

    memory: memoryStore({ db }),

    // P4's slots.
    activity: activityReader({ db }),
    notices: noticeReader({ db }),

    today: todayStore({ db, hook }),

    routines: routineStore({ db }),

    library: libraryStore({ db, bucket: env.FILES }),
    connectors: connectorAccountStore({ db, hook }),
    notify: notifyChannelStore({ db, hook }),

    // P8 C1's slot.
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
    proactive: proactiveStore({ db, hook, env }),
    proactiveSlack: proactiveSlackStore({ db, hook }),
  }
}
