// Every R2 prefix the product writes (ops/tables/completeness.test.ts fails when one isn't in the table registry).
// Each owner adds its prefixes at its own anchor below, each with its registry entry and key builders, in the same PR.
export const R2_PREFIXES = [
  'photos/',
  // The brand's logo (server/db/brand-logo.ts); entry in ops/tables/core.ts.
  'brand-logo/',

  // 'sessions/' and 'files/'; entries in ops/tables/files.ts.
  'sessions/',
  // INVARIANT (see CHAT_FILES_PREFIX): every live object here has a chat_files row naming its key.
  'files/',

  // The audit log's daily copy (entry in ops/tables/usage.ts).
  'audit-copy/',

  // Library uploads (entry in ops/tables/library.ts).
  'library/',
  // Small copies of the Library's pictures (entry in ops/tables/library.ts).
  'small/',

  // Backups, restores and the deletion log (entries in ops/tables/p8.ts).
  'backups/',
  'restore/',
  'deletion-log/',

  // Dictation's speech model, an app file (entry in ops/tables/dictation.ts).
  'dictation-model/',
] as const

/** An id that goes into a key: no separator, so it can't leave its place in the layout. */
const segment = (what: string, value: string): string => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`r2-keys: ${what} ${JSON.stringify(value)} can't go into a key`)
  return value
}

/** A member's photo object: `photos/<memberId>/<random>`, a new key on every upload. */
export const photoKey = (memberId: string, random: string): string => `photos/${memberId}/${random}`
/** The brand's logo object: `brand-logo/<version>`, a new random version on every upload. */
export const brandLogoKey = (version: string): string => `brand-logo/${version}`

// Key builders (sessions/, files/).
/** The bucket a module writes only through these builders (the egress's store route). */
export type KeyedBucket = R2Bucket
/** A session's folder in the store: `sessions/<chatId>/<sessionId>/<projectHash>/`. */
export const sessionPrefix = (chatId: string, sessionId: string, projectHash: string): string => `sessions/${chatId}/${sessionId}/${projectHash}/`
/** One stored part: `<sub>` is `m` (the main transcript) or `s/<encodeURIComponent(subpath)>` (a subagent's). */
export const sessionKey = (chatId: string, sessionId: string, projectHash: string, sub: string, part: string): string =>
  `${sessionPrefix(chatId, sessionId, projectHash)}${sub}/${part}.json`
/**
 * A chunk of stored parts (egress/store.ts): `<sub>/c/<first>.<last>.<cover>.<body>.json`, one level below the parts so
 * a listing of parts skips it. `firstPart` and `lastPart` are part ids, `cover` and `body` 32 hex characters each.
 */
export const sessionChunkKey = (chatId: string, sessionId: string, projectHash: string, sub: string, firstPart: string, lastPart: string, cover: string, body: string): string =>
  `${sessionPrefix(chatId, sessionId, projectHash)}${sub}/c/${firstPart}.${lastPart}.${cover}.${body}.json`

/**
 * The prefix of every chat file's bytes (the orphan sweep lists it). INVARIANT: every live object under `files/` has a
 * `chat_files` row naming its key; the sweep deletes old objects with none. Any new holder of a `files/` key must be added
 * to the sweep's lookup (files-io/orphan-sweep.ts `namedSql`) in the same PR; `orphan-sweep.test.ts` pins the callers.
 */
export const CHAT_FILES_PREFIX = 'files/'
/** A chat file's bytes: `files/<chatId>/<fileId>` (an attachment or an output). */
export const chatFileKey = (chatId: string, fileId: string): string => `${CHAT_FILES_PREFIX}${chatId}/${fileId}`
/** A deck's PDF preview: `files/<chatId>/<fileId>.pdf`, beside the deck, named by its row's `preview_key`. */
export const previewKey = (chatId: string, fileId: string): string => `${chatFileKey(chatId, fileId)}.pdf`
/** Every file of one chat, `files/<chatId>/` (the chat cascade lists and deletes it). */
export const chatFilesPrefix = (chatId: string): string => `${CHAT_FILES_PREFIX}${segment('chatId', chatId)}/`
/** Every session of one chat, `sessions/<chatId>/` (the chat cascade lists and deletes it). */
export const chatSessionsPrefix = (chatId: string): string => `sessions/${segment('chatId', chatId)}/`

// Key builders (audit-copy/).
/** One range of the audit log's daily copy: `audit-copy/<date>/<fromId>-<toId>.jsonl`. */
export const auditCopyKey = (date: string, fromId: number, toId: number): string => `audit-copy/${date}/${fromId}-${toId}.jsonl`

// Key builder (library/).
/** A team upload's bytes: `library/<fileId>`. */
export const libraryKey = (fileId: string): string => `library/${fileId}`

// Key builder (small/).
/**
 * The small copy of a picture: `small/<the original's key>`. The original's key holds a file id made once per version, so
 * a replaced file never finds the old copy. INVARIANT: a copy goes with its original (`deleteKeys`, ops/delete/r2.ts).
 */
export const SMALL_PICTURES_PREFIX = 'small/'
export const smallPictureKey = (originalKey: string): string => `${SMALL_PICTURES_PREFIX}${originalKey}`

// Key builder (dictation-model/).
/** One file of dictation's speech model: `dictation-model/<version>/<file>`. */
export const dictationModelKey = (version: string, file: string): string => `dictation-model/${version}/${file}`

// Key builders (backups/, restore/, deletion-log/).
/** A backup's manifest, written last: `backups/d1/<backupId>/manifest.json`. No manifest, no backup. */
export const backupManifestKey = (backupId: string): string => `backups/d1/${segment('backupId', backupId)}/manifest.json`

/** One part (up to 1,000 rows, NDJSON) of one table in a backup: `backups/d1/<backupId>/<table>/<00000>.ndjson`. */
export const backupPartKey = (backupId: string, table: string, part: number): string =>
  `backups/d1/${segment('backupId', backupId)}/${segment('table', table)}/${String(part).padStart(5, '0')}.ndjson`

/** A file of one restore: `restore/<restoreId>/<name>`, `name` a relative path such as `record.json`. */
export const restoreKey = (restoreId: string, name: string): string => {
  if (!name || name.startsWith('/') || name.split('/').some(s => s === '' || s === '..')) throw new Error(`r2-keys: restore file name ${JSON.stringify(name)} can't go into a key`)
  return `restore/${segment('restoreId', restoreId)}/${name}`
}

/**
 * One deletion-log entry: `deletion-log/<atMs, 13 digits>-<runId>-<step, 4 digits>-<phase>.json`. A listing
 * sorts by time across runs and, within one run (one clock, so one `atMs`), by `step`: the run numbers its entries
 * 0, 1, 2... in write order.
 */
export const deletionLogKey = (atMs: number, runId: string, step: number, phase: string): string => {
  if (!Number.isSafeInteger(atMs) || atMs < 0 || atMs > 9_999_999_999_999) throw new Error(`r2-keys: atMs ${JSON.stringify(atMs)} can't go into a key`)
  if (!Number.isSafeInteger(step) || step < 0 || step > 9999) throw new Error(`r2-keys: step ${JSON.stringify(step)} can't go into a key`)
  return `deletion-log/${String(atMs).padStart(13, '0')}-${segment('runId', runId)}-${String(step).padStart(4, '0')}-${segment('phase', phase)}.json`
}
