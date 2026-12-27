// Part of `npm run lint`: AST and DDL guard for SQL query safety, backup-safe triggers, and export privacy projections.
// Rules:
//   1. order-by-no-tiebreaker: ORDER BY on a millisecond timestamp column (*_at_ms, at_ms) without a deterministic
//      tie-breaker column (id, rowid, n, ord, seq, key, etc.) can flip same-millisecond order when an index is added.
//   2. trigger-clobbers-restore: an AFTER INSERT trigger in server/migrations/*.sql that UPDATEs a column on the same
//      table without `WHEN ... NEW.<col> IS NULL` overwrites historical values during backup restore.
//   3. export-denylist: `without(...)` denylist projections in ops/export/brand-for-caller.ts leak newly added columns
//      by default; new policies must use explicit column allowlists.
//
// Pre-existing sites live in check-sql-safety.allow.json with exact per-file counts that can only shrink.
// Usage, in app/: node scripts/check-sql-safety.mjs [root dir] [allow file]
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseAst } from 'rolldown/parseAst'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'testing', 'fixtures'])
const TEST_HELPER_FILE = /(?:^|\/)test-(?:support|kit|oracle|fixtures|controls|fakes|issuer)\.ts$/
const TIEBREAKER_RE = /\b(?:rowid|id|n|ord|seq|key|made|number|slug|name|day|month|date|local_date|tool_use_id|slot_key|turn_id|run_id|action_id|message_id|chat_id|account_id|member_id|item_id|variant_id|path|hash)\b/i

const children = node => {
  if (!node || typeof node !== 'object') return []
  const out = []
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) {
      for (const item of v) if (item && typeof item === 'object' && typeof item.type === 'string') out.push(item)
    } else if (v && typeof v === 'object' && typeof v.type === 'string') out.push(v)
  }
  return out
}

const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return
  if (fn(node) === false) return
  for (const c of children(node)) walk(c, fn)
}

/** Check SQL strings inside a TS file for ORDER BY timestamp without tie-breaker and export denylist calls. */
export function checkTsFile(rel, source) {
  const lang = rel.endsWith('.tsx') ? 'tsx' : 'ts'
  const program = parseAst(source, { lang, sourceType: 'module' }, rel)
  const lineOf = offset => source.slice(0, offset).split('\n').length
  const hits = []

  const checkSqlText = (text, startOffset) => {
    for (const m of text.matchAll(/\bORDER\s+BY\s+([a-z0-9_.,\s]+)/gi)) {
      const clause = m[1].split(/\b(?:LIMIT|OFFSET|UNION|EXCEPT|INTERSECT|\)|;)\b/i)[0].trim()
      if (!/(?:^|[\s.,])(?:[a-z_]+_)?at_ms\b/i.test(clause)) continue
      const cols = clause.split(',').map(c => c.trim().replace(/\s+(?:ASC|DESC)\b/gi, '').trim()).filter(Boolean)
      const hasTiebreaker = cols.length >= 2 && cols.slice(1).some(c => TIEBREAKER_RE.test(c.split('.').pop() ?? c))
      if (!hasTiebreaker) {
        hits.push({
          rule: 'order-by-no-tiebreaker',
          line: lineOf(startOffset + m.index),
          detail: `\`ORDER BY ${clause}\` sorts by timestamp without a deterministic tie-breaker`,
        })
      }
    }
  }

  walk(program, node => {
    if (rel.startsWith('server/')) {
      if (node.type === 'Literal' && typeof node.value === 'string' && /ORDER\s+BY/i.test(node.value)) {
        checkSqlText(node.value, node.start)
      } else if (node.type === 'TemplateLiteral') {
        const joined = node.quasis.map(q => q.value.raw).join(' ? ')
        if (/ORDER\s+BY/i.test(joined)) checkSqlText(joined, node.start)
      }
    }
    if (rel === 'ops/export/brand-for-caller.ts' && node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' && node.callee.name === 'without') {
      hits.push({
        rule: 'export-denylist',
        line: lineOf(node.start),
        detail: '`without(...)` denylist projection in brand-for-caller.ts (prefer explicit column allowlist)',
      })
    }
  })

  return hits
}

/** Check a SQL migration file for AFTER INSERT self-UPDATE triggers lacking `WHEN NEW.<col> IS NULL`. */
export function checkSqlMigration(rel, source) {
  const hits = []
  const cleaned = source.replace(/--[^\n]*/g, m => ' '.repeat(m.length)).replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
  for (const m of cleaned.matchAll(/\bCREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)\s+AFTER\s+INSERT\s+ON\s+(\w+)([\s\S]*?)\bEND\s*;/gi)) {
    const [, triggerName, tableName, body] = m
    const updateMatch = new RegExp(`\\bUPDATE\\s+${tableName}\\s+SET\\s+(\\w+)\\s*=`, 'i').exec(body)
    if (!updateMatch) continue
    const col = updateMatch[1]
    const beforeBegin = body.split(/\bBEGIN\b/i)[0] ?? ''
    const guardsNull = new RegExp(`\\bWHEN\\b[\\s\\S]*\\bNEW\\.${col}\\s+IS\\s+NULL\\b`, 'i').test(beforeBegin)
    if (!guardsNull) {
      const line = source.slice(0, m.index).split('\n').length
      hits.push({
        rule: 'trigger-clobbers-restore',
        line,
        detail: `trigger \`${triggerName}\` updates \`${tableName}.${col}\` on INSERT without \`WHEN ... NEW.${col} IS NULL\``,
      })
    }
  }
  return hits
}

function walkFiles(dir, pred, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, pred, out)
    else if (pred(p)) out.push(p)
  }
  return out
}

function main([rootArg, allowArg]) {
  const root = rootArg ?? fileURLToPath(new URL('..', import.meta.url))
  const allowFile = allowArg ?? fileURLToPath(new URL('./check-sql-safety.allow.json', import.meta.url))
  const allowed = new Map(Object.entries(JSON.parse(readFileSync(allowFile, 'utf8'))))
  const problems = []
  let totalExisting = 0

  const record = (rel, list) => {
    const byRule = new Map()
    for (const h of list) {
      const key = `${h.rule}:${rel}`
      byRule.set(key, [...(byRule.get(key) ?? []), h])
    }
    for (const [key, group] of byRule) {
      const n = allowed.get(key) ?? 0
      allowed.delete(key)
      totalExisting += group.length
      if (group.length > n) {
        const at = group.map(h => `  ${rel}:${h.line}  [${h.rule}] ${h.detail}`).join('\n')
        problems.push(`${key}: ${group.length} hit(s), ${n} allowed:\n${at}`)
      } else if (group.length < n) {
        problems.push(`${key}: ${group.length} hit(s) left, ${n} in check-sql-safety.allow.json: lower it to ${group.length}`)
      }
    }
  }

  for (const dir of ['server', 'ops/export']) {
    for (const file of walkFiles(join(root, dir), p => /\.tsx?$/.test(p) && !/\.test\.|\.spec\.|\.d\.ts$/.test(p) && !TEST_HELPER_FILE.test(p.replaceAll('\\', '/'))).sort()) {
      const rel = relative(root, file).replaceAll('\\', '/')
      record(rel, checkTsFile(rel, readFileSync(file, 'utf8')))
    }
  }
  for (const file of walkFiles(join(root, 'server/migrations'), p => p.endsWith('.sql')).sort()) {
    const rel = relative(root, file).replaceAll('\\', '/')
    record(rel, checkSqlMigration(rel, readFileSync(file, 'utf8')))
  }

  for (const [key, n] of allowed) {
    problems.push(`${key}: 0 hits left, ${n} in check-sql-safety.allow.json: remove its line`)
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`sql safety: no new untiebroken timestamp sorts, restore-clobbering triggers, or export denylists (${totalExisting} grandfathered)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
