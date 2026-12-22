// Every recorded trace the demo names exists. The traces load on demand (traces.ts), so a name with no recording isn't caught at
// load any more: this test is where a typo in the sample data, or a trace deleted from traces.json, fails. It would fail if:
//  1. a trace named in any sample-data file (a `trace` field, or one ending in `Trace`) isn't in traces.json;
//  2. a trace the scripts name in code (the fallbacks, the web and long-job answers) isn't in traces.json;
//  3. a trace's first step isn't the whole run, or a step falls outside it (traces.ts checks this when it loads);
//  4. a step's label or detail, which the trace panel shows, says "chat" where the product says "task".
import { describe, expect, it } from 'vitest'
import chatScript from '@sample/chat-script.json'
import { traceKey } from './mock-data'
import { traces } from './traces'

const files = import.meta.glob<unknown>('./sample-data/*.json', { eager: true, import: 'default' })

/** Every string the sample data gives a `trace` field (or one such as `firstDayTrace`), with where it was found. */
function named(value: unknown, where: string, out: [string, string][] = []): [string, string][] {
  if (Array.isArray(value)) value.forEach((v, i) => named(v, `${where}[${i}]`, out))
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' && (k === 'trace' || k.endsWith('Trace'))) out.push([`${where}.${k}`, v])
      else named(v, `${where}.${k}`, out)
    }
  }
  return out
}

const IN_CODE = ['generic', 'stuck', 'query', 'morning', 'draft', 'web-fetch', 'web-search', 'web-lookup', 'catalog-audit-start', 'long-job-run']

describe('the recorded traces', () => {
  it('has a recording for every trace the sample data names', () => {
    const all = Object.entries(files).flatMap(([f, v]) => named(v, f))
    expect(all.length).toBeGreaterThan(20)
    expect(all.filter(([, t]) => !Object.hasOwn(traces, traceKey(t))).map(([where, t]) => `${where}: "${t}"`)).toEqual([])
  })

  it('has a recording for every trace the scripts name in code', () => {
    expect(IN_CODE.filter(t => !Object.hasOwn(traces, traceKey(t)))).toEqual([])
  })

  it('words every step a person reads as a task, never a chat', () => {
    const words: string[] = []
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk)
      else if (typeof v === 'object' && v !== null) {
        for (const [k, x] of Object.entries(v)) {
          if (typeof x === 'string' && (k === 'label' || k === 'detail')) words.push(x)
          else walk(x)
        }
      }
    }
    walk(files['./sample-data/traces.json'])
    expect(words.length).toBeGreaterThan(100)
    expect(words.filter(w => /\bchats?\b/i.test(w))).toEqual([])
  })

  it('shows the Black Friday answer with the same reads as its steps, the purchase orders from Xero', () => {
    const scripted = chatScript.scripted.find(r => r.trace === 'black-friday')!
    const read = traces[traceKey('black-friday')]!.steps.filter(s => s.kind === 'tool').map(s => s.label)
    expect(read).toHaveLength(scripted.thinking!.length)
    expect(read.filter(l => l.startsWith('Xero'))).toHaveLength(scripted.thinking!.filter(t => t.includes('__xero_')).length)
  })

  it('names a trace by its first word', () => {
    expect(traceKey('routine (without the approval step)')).toBe('routine')
  })
})
