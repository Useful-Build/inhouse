// The BrandAgent's composition root (p3-design section 12): the real pool, files and usage ports, one anchor per owner.
// Each owner fills only its own anchor, in its own PR; nobody edits another's. W1's first PR typed each anchor with its
// port (ports.ts) and made it return the fake under testing/; each owner then returns its real port there. The pool
// lives in the BrandAgent, so its anchor also gets the object's parts (its SQLite, scheduler, clock and placement hooks).
import type { BrandAgentParts, BrandAgentPorts, FileLedgerPort, OnDeferredHook, PauseHook, RunnerPoolPort, UsageLedgerPort } from './ports.ts'
import { createUsageLedger } from '../../usage/ledger.ts'
import { fileStore } from '../../files-io/store.ts'
import type { StoredFile } from '../../files-io/store.ts'
import type { ChatFile } from './ports.ts'
import { runnerPool } from '../runner/pool.ts'
import type { JobDeps } from './jobs/types.ts'
import { jobNoticeInput } from './jobs/notice.ts'
import { addNotice } from '../../notices/store.ts'
import { resolveTurnSettings } from '../../api/runs.ts'
import { openStores } from '../../db/stores.ts'
import { createLagTable, outboxPauseHook } from '../../outbox/gate.ts'
import type { AsksDeps } from './asks.ts'
import type { CheckBackDeps } from './check-back.ts'
import { outboxNotifier } from '../../outbox/notify.ts'
import { JOB_TEXTS } from '../../prompt/job.ts'
import { ACTION_TEXTS } from '../../prompt/actions.ts'
import { CHECK_BACK_TEXTS } from '../../prompt/check-back.ts'
import { routineOriginOfChat, submitSettings } from '../../routines/brand.ts'
import { questionOnDeferred } from '../../questions/ask.ts'

/** The ports the BrandAgent runs on, built once per object from its env. */
export function composePorts(env: Env, parts: BrandAgentParts): BrandAgentPorts {
  return {
    pool: poolPort(env, parts),

    files: filesPort(env),

    usage: usagePort(env),
  }
}

// ---------- W2's anchor (p3-w2.md): RunnerPoolPort ----------
function poolPort(env: Env, parts: BrandAgentParts): RunnerPoolPort {
  return runnerPool(env, parts)
}

// ---------- W3's anchor (p3-w3.md): FileLedgerPort ----------
function filesPort(env: Env): FileLedgerPort {
  const files = fileStore({ db: env.DB, bucket: env.FILES })
  const chatFile = (f: StoredFile): ChatFile =>
    ({
      id: f.id, chatId: f.chatId, kind: f.kind, path: f.path, name: f.name, contentType: f.contentType, bytes: f.bytes, sha256: f.sha256, turnId: f.turnId,
      ...(f.previewPages === undefined ? {} : { previewPages: f.previewPages }),
    })
  return {
    async confirm(chatId, turnId, path, sha256, nowMs) {
      const f = await files.confirm(chatId, turnId, path, sha256, nowMs)
      return f && chatFile(f)
    },
    async previewed(chatId, turnId, path, sha256, pages) {
      const f = await files.previewed(chatId, turnId, path, sha256, pages)
      return f && chatFile(f)
    },
    async inputsOf(chatId, fileIds) {
      const r = await files.inputsOf(chatId, fileIds)
      return 'missing' in r ? r : { ok: true, files: r.files.map(chatFile) }
    },
    holdsAny: chatId => files.holdsAny(chatId),
  }
}

// ---------- W4's anchor (p3-w4.md): UsageLedgerPort ----------
// The D1 ledger (usage/ledger.ts). Its `settle` also takes the runner's cost as a 4th argument (stored, never added).
function usagePort(env: Env): UsageLedgerPort {
  return createUsageLedger({ db: env.DB })
}

// ---------- P6's anchor (p6-design section 14, asks 3 and 4): pause hooks and onDeferred ----------
// P6 W1 (the pause hook, T10) and P6 W3 (`onDeferred`) fill only this function, lines only, in wave 5 (A4, 2026-11-20).

/** What P6 hooks into the BrandAgent. */
export interface P6Hooks {
  pause: PauseHook[]
  onDeferred: OnDeferredHook | null
}

export function p6Hooks(env: Env, parts: BrandAgentParts): P6Hooks {
  // The outbox's lag record (the gate health signal), created once here so its reads do no DDL.
  createLagTable(parts.sql)
  return {
    // The outbox's gate kept in step with the object's pause flag on every Pause and Resume.
    pause: [outboxPauseHook({ db: env.DB, sql: parts.sql, notify: outboxNotifier(env) })],
    // A deferred `question_ask` asks its question (server/questions/ask.ts).
    onDeferred: questionOnDeferred,
  }
}

/** Registers P6's hooks on the engine (index.ts, once per object): each pause hook in order, `onDeferred` when set. */
export function wireP6(core: { registerPauseHook(h: PauseHook): void; setOnDeferred(h: OnDeferredHook | null): void }, hooks: P6Hooks): void {
  for (const h of hooks.pause) core.registerPauseHook(h)
  if (hooks.onDeferred !== null) core.setOnDeferred(hooks.onDeferred)
}

// ---------- M1-B's anchor (Stage 1, N3): the job engine's ports ----------
// M1-P wired the job texts (N20, prompt/job.ts): with them a person's turn that hits a limit becomes a job, and the
// 25-minute cut (JOB_CUT_MS) is on.

export function jobDeps(env: Env): JobDeps {
  return {
    texts: JOB_TEXTS,
    async memberActive(memberId) {
      const row = await env.DB.prepare('SELECT status FROM members WHERE id = ?').bind(memberId).first<{ status: string }>()
      return row !== null && row.status === 'active'
    },
    async settings(pickerId) {
      const r = await resolveTurnSettings(openStores(env).settings, pickerId)
      if ('refused' in r) return { refused: r.refused.code === 'invalid' ? 'invalid' : 'model_off' }
      return r
    },
    async notify(n) {
      await env.DB.batch([addNotice(env.DB, jobNoticeInput(n))])
    },
  }
}

// ---------- M2-D's anchor (Stage 1, N14): the asks' ports ----------
// M2-G wired the action texts (N20, prompt/actions.ts): with them an action's result that comes after the asking turn
// ended is sent into the chat as one resume turn.

export function asksDeps(env: Env): AsksDeps {
  return {
    texts: ACTION_TEXTS,
    settings: jobDeps(env).settings,
    // A resume whose asking turn is gone or whose model is off runs on the brand's default model; in a routine's run chat,
    // on the model its routine runs on (a system routine's floor).
    defaultSettings: async chatId => submitSettings(env.DB, await routineOriginOfChat(env.DB, chatId)),
  }
}

// ---------- the check-back's ports (check-back.ts) ----------
// The turn's text is prompt text (prompt/check-back.ts), wired with the prompt version that teaches the tool. Null texts
// would switch check-backs off: `check_back` answers that it isn't available and nothing is scheduled.

export function checkBackDeps(env: Env): CheckBackDeps {
  const asks = asksDeps(env)
  return { texts: CHECK_BACK_TEXTS, settings: asks.settings, defaultSettings: asks.defaultSettings }
}
