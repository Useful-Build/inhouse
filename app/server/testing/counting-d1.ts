// A D1 binding that counts what the Worker asks of it: how many reads and writes, and how many reads started while none
// was in flight (reads in a row). The count guards pin these numbers for a hot path (docs/ci.md, "Count guards").

export type D1Counts = {
  /** Statements run through `first`, `all`, `run` or `raw`, and every `batch` (one round trip). */
  reads: number
  /** Round trips that started while no other was in flight: the length of the longest chain, when each waits on the one before. */
  inARow: number
  inFlight: number
  /** The round trips whose SQL starts with INSERT, UPDATE, DELETE or REPLACE, and every `batch`. */
  writes: number
}

const WRITES = /^\s*(insert|update|delete|replace)\b/i

export function countingD1(db: D1Database): { db: D1Database; n: D1Counts } {
  const n: D1Counts = { reads: 0, inARow: 0, inFlight: 0, writes: 0 }
  const track = async <R>(run: () => Promise<R>, write: boolean): Promise<R> => {
    if (n.inFlight === 0) n.inARow++
    n.reads++
    if (write) n.writes++
    n.inFlight++
    try { return await run() } finally { n.inFlight-- }
  }
  const wrap = (s: D1PreparedStatement, sql: string): D1PreparedStatement => new Proxy(s, {
    get(target, key) {
      if (key === 'bind') return (...a: unknown[]) => wrap(target.bind(...a), sql)
      const v = Reflect.get(target, key)
      if (key === 'first' || key === 'all' || key === 'run' || key === 'raw') return (...a: unknown[]) => track(() => v.apply(target, a), WRITES.test(sql))
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
  const proxy = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql), sql)
      if (key === 'batch') return (s: D1PreparedStatement[]) => track(() => target.batch(s), true)
      const v = Reflect.get(target, key)
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
  return { db: proxy, n }
}

/** A D1 binding that notes the text of every statement prepared on it, in order. */
export function recordingD1(db: D1Database): { db: D1Database; sql: string[] } {
  const sql: string[] = []
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') return (q: string) => { sql.push(q); return target.prepare(q) }
      const v = Reflect.get(target, prop) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
  return { db: proxy, sql }
}
