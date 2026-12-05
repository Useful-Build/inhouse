// Setup for the server tests (CH-25, round 1 Sonnet M3): in the Workers pool, a timer callback that throws is an
// uncaught exception workerd only prints, and the run still passes (a rejected promise does fail it, as in node). Each
// timer callback is wrapped here: what it throws is kept, rethrown to workerd as before, and fails the test running
// then (its file is named in the report), or the file's last test when it lands after every test.
import { afterAll, afterEach } from 'vitest'

const thrown: unknown[] = []
const keep = <A extends unknown[]>(fn: (...a: A) => unknown) => (...a: A) => {
  try {
    return fn(...a)
  } catch (err) {
    thrown.push(err)
    throw err
  }
}
const realSetTimeout = globalThis.setTimeout
const realSetInterval = globalThis.setInterval
globalThis.setTimeout = ((fn: unknown, ...rest: unknown[]) =>
  (realSetTimeout as (...a: unknown[]) => unknown)(typeof fn === 'function' ? keep(fn as (...a: unknown[]) => unknown) : fn, ...rest)) as typeof setTimeout
globalThis.setInterval = ((fn: unknown, ...rest: unknown[]) =>
  (realSetInterval as (...a: unknown[]) => unknown)(typeof fn === 'function' ? keep(fn as (...a: unknown[]) => unknown) : fn, ...rest)) as typeof setInterval

const failOnThrown = () => {
  if (thrown.length === 0) return
  const errs = thrown.splice(0)
  throw new Error(`a timer callback threw while this test file ran (${errs.length}): ${errs.map(e => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))).join('; ')}`, { cause: errs[0] })
}
afterEach(failOnThrown)
afterAll(failOnThrown)
