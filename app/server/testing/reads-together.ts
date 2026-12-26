/**
 * `db` for reads only: the ones asked for in one moment go as one batch, so a store's many reads at once cost one trip.
 * For tests that read a store hundreds of times. Test code only.
 */
export function readsTogether(db: D1Database): D1Database {
  type Asked = { st: D1PreparedStatement; done: (r: D1Result) => void; failed: (e: unknown) => void }
  let asked: Asked[] = []
  const send = async () => {
    const now = asked
    asked = []
    try {
      const results = await db.batch(now.map(a => a.st))
      now.forEach((a, i) => a.done(results[i]!))
    } catch (e) {
      for (const a of now) a.failed(e)
    }
  }
  const all = (st: D1PreparedStatement) => new Promise<D1Result>((done, failed) => {
    if (asked.push({ st, done, failed }) === 1) queueMicrotask(() => { void send() })
  })
  const read = (st: D1PreparedStatement) => ({
    bind: (...values: unknown[]) => read(st.bind(...values)),
    all: () => all(st),
    first: async (column?: string) => {
      if (column !== undefined) throw new Error('readsTogether: first has no column')
      return (await all(st)).results[0] ?? null
    },
  })
  return { prepare: (sql: string) => read(db.prepare(sql)) } as unknown as D1Database
}
