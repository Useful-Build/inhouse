// The BrandAgent's composition root: the real pool, files and usage ports. The pool gets the object's parts (its SQLite,
// scheduler, clock and placement hooks) because it lives there.
import type { BrandAgentParts, BrandAgentPorts, FileLedgerPort, OnDeferredHook, PauseHook } from './ports.ts'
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
    pool: runnerPool(env, parts),
    files: filesPort(env),
    // Its `settle` also takes the runner's cost as a 4th argument (stored, never added).
    usage: createUsageLedger({ db: env.DB }),
  }
}

/** The chat files as the engine sees them. Named fields only, so a field only the server should see (where the bytes are, who saved it) never reaches the engine unnoticed. */
export function filesPort(env: Env): FileLedgerPort {
  const files = fileStore({ db: env.DB, bucket: env.FILES })
  const chatFile = (f: StoredFile): ChatFile =>
    ({
      id: f.id, chatId: f.chatId, kind: f.kind, path: f.path, name: f.name, contentType: f.contentType, bytes: f.bytes, sha256: f.sha256, turnId: f.turnId,
      ...(f.previewPages === undefined ? {} : { previewPages: f.previewPages }),
      ...(f.parts === undefined ? {} : { parts: f.parts }),
      ...(f.image === undefined ? {} : { image: f.image }),
      ...(f.pixels === undefined ? {} : { pixels: f.pixels }),
      ...(f.pick === undefined ? {} : { pick: f.pick }),
    })
  return {
    async confirm(chatId, turnId, path, sha256, nowMs, parts) {
      const f = await files.confirm(chatId, turnId, path, sha256, nowMs, parts)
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
    async choose(...args) {
      const { results, drafts } = await files.choose(...args)
      return { results: results.map(chatFile), drafts }
    },
    async chosenOf(chatId, turnId) {
      const { results, drafts } = await files.chosenOf(chatId, turnId)
      return { results: results.map(chatFile), drafts }
    },
  }
}

/** Wires the outbox's gate and the asked questions onto the engine (index.ts, once per object). */
export function wireP6(core: { registerPauseHook(h: PauseHook): void; setOnDeferred(h: OnDeferredHook): void }, env: Env, parts: Pick<BrandAgentParts, 'sql'>): void {
  // The outbox's lag record (the gate health signal), created once here so its reads do no DDL.
  createLagTable(parts.sql)
  // The outbox's gate kept in step with the object's pause flag on every Pause and Resume.
  core.registerPauseHook(outboxPauseHook({ db: env.DB, sql: parts.sql, notify: outboxNotifier(env) }))
  // A deferred `question_ask` asks its question (server/questions/ask.ts).
  core.setOnDeferred(questionOnDeferred)
}

/** The job engine's ports: with the texts, a person's turn that hits a limit becomes a job, and the 25-minute cut (JOB_CUT_MS) is on. */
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

/** The asks' ports: with the texts, an action's result that comes after its asking turn ended goes into the chat as one resume turn. */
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
