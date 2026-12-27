// Probes for scripts/check-sql-safety.mjs: verifies timestamp ORDER BY tie-breakers, backup-safe AFTER INSERT
// triggers, and export denylist detection fail on real past bug patterns and pass on fixed code.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { checkSqlMigration, checkTsFile } from './check-sql-safety.mjs'

const script = fileURLToPath(new URL('./check-sql-safety.mjs', import.meta.url))

describe('check-sql-safety rules', () => {
  test('order-by-no-tiebreaker catches bare timestamp ORDER BY and passes with a deterministic tie-breaker', () => {
    const broken = `
      export const q = (db: D1Database) => db.prepare('SELECT id FROM today_stopped ORDER BY at_ms DESC').all()
    `
    expect(checkTsFile('server/today/stopped.ts', broken).map(h => h.rule)).toEqual(['order-by-no-tiebreaker'])

    const fixed = `
      export const q = (db: D1Database) => db.prepare('SELECT id FROM today_stopped ORDER BY at_ms DESC, made DESC').all()
    `
    expect(checkTsFile('server/today/stopped.ts', fixed)).toEqual([])
  })

  test('trigger-clobbers-restore catches AFTER INSERT self-UPDATE without WHEN NEW.col IS NULL', () => {
    const broken = `
      CREATE TRIGGER outbox_actions_pin_mark AFTER INSERT ON outbox_actions
      WHEN NEW.operation = 'mcp.tool.call'
      BEGIN
        UPDATE outbox_actions SET mark_rev = 0 WHERE id = NEW.id;
      END;
    `
    expect(checkSqlMigration('server/migrations/0898_test.sql', broken).map(h => h.rule)).toEqual(['trigger-clobbers-restore'])

    const fixed = `
      CREATE TRIGGER outbox_actions_pin_mark AFTER INSERT ON outbox_actions
      WHEN NEW.operation = 'mcp.tool.call' AND NEW.mark_rev IS NULL
      BEGIN
        UPDATE outbox_actions SET mark_rev = 0 WHERE id = NEW.id;
      END;
    `
    expect(checkSqlMigration('server/migrations/0898_test.sql', fixed)).toEqual([])
  })

  test('export-denylist catches without() projections in ops/export/brand-for-caller.ts', () => {
    const broken = `
      const policy = { project: (row: Record<string, unknown>) => without(row, ['chat_id']) }
      export { policy }
    `
    expect(checkTsFile('ops/export/brand-for-caller.ts', broken).map(h => h.rule)).toEqual(['export-denylist'])

    const fixed = `
      const policy = { project: ({ id, state }: Record<string, unknown>) => ({ id, state }) }
      export { policy }
    `
    expect(checkTsFile('ops/export/brand-for-caller.ts', fixed)).toEqual([])
  })

  test('CLI fails when allowlist is exceeded or stale and passes when exact', () => {
    const root = mkdtempSync(join(tmpdir(), 'sql-safety-'))
    try {
      mkdirSync(join(root, 'server'), { recursive: true })
      writeFileSync(join(root, 'server/a.ts'), "export const q = 'SELECT id FROM t ORDER BY created_at_ms'\n")
      const allow = join(root, 'allow.json')
      writeFileSync(allow, '{}')
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)

      writeFileSync(allow, JSON.stringify({ 'order-by-no-tiebreaker:server/a.ts': 1 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(0)

      writeFileSync(allow, JSON.stringify({ 'order-by-no-tiebreaker:server/a.ts': 2 }))
      expect(spawnSync(process.execPath, [script, root, allow], { encoding: 'utf8' }).status).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
