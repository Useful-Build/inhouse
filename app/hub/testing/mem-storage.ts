// Stand-ins for the singleton DO's storage in the fakes' node tests: get, put, delete and list by prefix in key order,
// values copied in and out as the DO's structured clone does.
import { KEYS_PER_CALL, type FakeStorage } from './write-store'

export class MemKv implements Pick<SyncKvStorage, 'get' | 'put' | 'delete' | 'list'> {
  readonly m = new Map<string, unknown>()
  get<T>(key: string): T | undefined {
    return this.m.has(key) ? (structuredClone(this.m.get(key)) as T) : undefined
  }
  put<T>(key: string, value: T): void {
    this.m.set(key, structuredClone(value))
  }
  delete(key: string): boolean {
    return this.m.delete(key)
  }
  *list<T>(o?: SyncKvListOptions): Iterable<[string, T]> {
    for (const k of [...this.m.keys()].sort()) if (k.startsWith(o?.prefix ?? '')) yield [k, structuredClone(this.m.get(k)) as T]
  }
}

/** The DO storage's shape the fakes use: the sync KV above, and async writes that land in it at once (in order). */
export class MemStorage implements FakeStorage {
  readonly kv = new MemKv()
  /** A put of this key is lost (as a failed unconfirmed write). */
  lose: string | null = null
  put(entries: Record<string, unknown>, _options?: { allowUnconfirmed: true }): Promise<void> {
    const n = Object.keys(entries).length
    if (n > KEYS_PER_CALL) return Promise.reject(new RangeError(`a put of ${n} keys exceeds the ${KEYS_PER_CALL}-key limit`))
    for (const [k, v] of Object.entries(entries)) if (k !== this.lose) this.kv.put(k, v)
    return Promise.resolve()
  }
  delete(keys: string[], _options?: { allowUnconfirmed: true }): Promise<number> {
    if (keys.length > KEYS_PER_CALL) return Promise.reject(new RangeError(`a delete of ${keys.length} keys exceeds the ${KEYS_PER_CALL}-key limit`))
    return Promise.resolve(keys.filter(k => this.kv.delete(k)).length)
  }
}
