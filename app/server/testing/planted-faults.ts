// The planted-fault check's test-only mock (CH-30): `plantFault(env.DB)` is the D1 binding a property file hands the
// outbox. In an ordinary run (no PLANTED_FAULT) it is the binding itself, unchanged. With PLANTED_FAULT=<id>
// (scripts/planted-faults.mjs sets it; vitest.config.ts hands it over with `provide`), every statement prepared through
// it has that fault's `find` replaced with its `replace` (server/testing/planted-fault-list.ts), so the product code
// runs with the bug while the property's oracle reads the database as usual. At the end of the file it prints how many
// statements the fault changed (`PLANTED_FAULT <id> changed <n> statements`), so a fault this file never reaches is seen
// as that, not as a miss.
import { afterAll, expect, inject } from 'vitest'
import { PLANTED_FAULTS } from './planted-fault-list.ts'

const raw = (inject as (key: string) => unknown)('plantedFault')
if (typeof raw !== 'string') throw new Error(`vitest.config.ts must provide plantedFault to the server project; got ${JSON.stringify(raw)}`)
const fault = raw === '' ? null : PLANTED_FAULTS.find(f => f.id === raw)
if (fault === undefined) throw new Error(`PLANTED_FAULT ${JSON.stringify(raw)} is not in server/testing/planted-fault-list.ts`)

/** The fault planted in this run, if any. */
export const PLANTED = fault

/** `db`, or `db` with this run's planted fault in every statement prepared through it. */
export function plantFault(db: D1Database): D1Database {
  if (!fault) return db
  let changed = 0
  afterAll(() => {
    console.error(`PLANTED_FAULT ${fault.id} changed ${changed} statements in ${expect.getState().testPath ?? '(this file)'}`)
  })
  return new Proxy(db, {
    get(d, key) {
      if (key === 'prepare') {
        return (sql: string) => {
          const planted = sql.split(fault.find).join(fault.replace)
          if (planted !== sql) changed++
          return d.prepare(planted)
        }
      }
      const v = Reflect.get(d, key) as unknown
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(d) : v
    },
  })
}
