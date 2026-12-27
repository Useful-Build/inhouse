// 0898 pins each stored outbox action to the revision of "Members can use changes" with an insert trigger. The trigger
// only pins a row whose insert leaves `mark_rev` out, so an app insert that names it would keep whatever it gave (a copy
// of another row's pin), and the setting could cover a card it never covered at its insert. A connected tool's batch
// remainder must copy its parent's pin (batch/answer.ts, batch/send.ts): the one insert that may name it, and this test
// changes with it.
import { describe, expect, it } from 'vitest'

describe('0898_outbox_mark_rev', () => {
  it('no app insert into outbox_actions names mark_rev: every app row is pinned by the trigger (failure 6)', () => {
    const sources = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts'], { query: '?raw', import: 'default', eager: true })
    let inserts = 0
    for (const [file, src] of Object.entries(sources)) {
      // A column array spread into an insert (store.ts INSERT_COLUMNS, batch/request.ts BATCH_COLUMNS) names it as a literal.
      expect(src, file).not.toMatch(/['"]mark_rev['"]/)
      // An update must never move a row's pin: the mark covers a row only at the revision made under.
      expect(src, file).not.toMatch(/\bSET\b[^;]*\bmark_rev\s*=/)
      for (const m of src.matchAll(/INSERT INTO outbox_actions\s*\(([^)]*)\)/g)) {
        inserts++
        expect(m[1], file).not.toMatch(/\bmark_rev\b/)
      }
    }
    // The scan read the outbox's own inserts (store.ts, batch/request.ts, batch/answer.ts, batch/send.ts), or it proved nothing.
    expect(inserts).toBeGreaterThanOrEqual(4)
  })
})
