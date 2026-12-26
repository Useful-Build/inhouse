// The storage calls a test's own isolate has running, so a harness can wait for them instead of sleeping. Importing this
// file wraps the methods of the D1 and R2 classes behind the test bindings, so every call is counted: the engine's, a
// store's, a wrapper's over `env.DB`. Each test file has its own isolate, so nothing outside the importing file changes.
// Not counted, so a test that needs one of these awaits it itself: reading an R2 object's body (a large one takes longer
// than the turns below), a call to another Durable Object or service, a timer, and a batch on a D1 session. A call whose
// object is aborted part way never settles, so every later wait in that file runs to its test's timeout.
import { env } from 'cloudflare:workers'

const running = new Set<Promise<unknown>>()

function track(proto: object, methods: readonly string[]): void {
  for (const name of methods) {
    const real = Reflect.get(proto, name) as unknown
    // A runtime that renames one would leave its calls uncounted, and a wait that ends too soon: stop here instead.
    if (typeof real !== 'function') throw new Error(`in-flight: the test binding has no ${name}()`)
    Object.defineProperty(proto, name, {
      configurable: true, writable: true,
      value(this: unknown, ...args: unknown[]) {
        const call = (real as (...a: unknown[]) => Promise<unknown>).apply(this, args)
        let done!: () => void
        const over = new Promise<void>(resolve => { done = resolve })
        running.add(over)
        // The caller gets the promise this follows, so a rejection nobody handles is still reported as unhandled.
        return call.finally(() => { running.delete(over); done() })
      },
    })
  }
}
track(Object.getPrototypeOf(env.DB) as object, ['batch', 'exec'])
track(Object.getPrototypeOf(env.DB.prepare('SELECT 1')) as object, ['first', 'all', 'run', 'raw'])
track(Object.getPrototypeOf(env.FILES) as object, ['head', 'get', 'put', 'delete', 'list'])

/**
 * One turn of the event loop: reading a body is I/O to the runtime, which runs every queued microtask before it answers.
 * Not `setTimeout(0)`, a real sleep of a millisecond or more here, nor a `MessageChannel`, whose message comes as a
 * microtask (no turn at all).
 */
const turn = () => new Response('x').text()

/** Turns in a row with no storage call running before the isolate counts as quiet. */
const QUIET_TURNS = 5

/** Waits until no D1 or R2 call is running, and none started over `QUIET_TURNS` turns of the event loop. */
export async function quiet(): Promise<void> {
  for (let still = 0; still < QUIET_TURNS; still++) {
    await turn()
    while (running.size > 0) {
      still = 0
      await Promise.all(running)
    }
  }
}
