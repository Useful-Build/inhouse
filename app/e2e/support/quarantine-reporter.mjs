// The quarantine lane's reporter (CH-26, scripts/quarantine.mjs has the terms). Off unless INHOUSE_QUARANTINE=1 (the
// CI demo quarters): a targeted run, the 20 repeats an entry needs to come out, and a laptop run always fail on any
// failed test. When on, a run that failed only because live quarantine entries failed in the `desktop` project passes,
// and says so loudly. A failure in any other project (Firefox, WebKit, visual, a11y, phone smoke), any other failed
// test, an error outside a test, or a quarantine file that breaks the terms keeps it failed.
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { entryId, liveQuarantine, quarantineHolds, TITLE_SEPARATOR } from '../../scripts/quarantine.mjs'

const APP = fileURLToPath(new URL('../..', import.meta.url))
const FILE = fileURLToPath(new URL('../../quarantine.json', import.meta.url))

/** The test's describe titles and its own, as an entry's `title` names them. */
const fullTitle = (test) => {
  const titles = [test.title]
  for (let s = test.parent; s && s.type === 'describe'; s = s.parent) titles.unshift(s.title)
  return titles.join(TITLE_SEPARATOR)
}

export default class QuarantineReporter {
  #failed = new Map()
  #errors = 0
  #file
  #today

  /** `file` and `today` (YYYY-MM-DD): build-support/quarantine.test.ts's own; the config passes neither. */
  constructor(options = {}) {
    this.#file = options.file ?? FILE
    this.#today = options.today ?? null
  }

  printsToStdio() {
    return false
  }

  onError() {
    this.#errors++
  }

  onTestEnd(test) {
    const file = relative(APP, test.location.file).split('\\').join('/')
    if (test.outcome() === 'unexpected') this.#failed.set(test.id, { project: test.parent.project()?.name ?? '', id: entryId({ file, title: fullTitle(test) }) })
    else this.#failed.delete(test.id)
  }

  onEnd(result) {
    if (process.env.INHOUSE_QUARANTINE !== '1' || result.status !== 'failed') return
    const failed = [...this.#failed.values()]
    let entries
    try {
      entries = liveQuarantine(this.#file, this.#today ?? new Date().toISOString().slice(0, 10), APP)
    } catch (err) {
      console.error(`quarantine: not applied. ${err instanceof Error ? err.message : err}`)
      return
    }
    if (!quarantineHolds(failed, entries, this.#errors)) return
    console.log('quarantine: the run failed only on quarantined tests in the desktop project, so it passes. Each still has to be fixed by its expiry:')
    for (const f of failed) {
      const e = entries.find(x => entryId(x) === f.id)
      console.log(`  ${f.id} failed (quarantined until ${e.expires}, ${e.issue}, ${e.owner})`)
    }
    return { status: 'passed' }
  }
}
