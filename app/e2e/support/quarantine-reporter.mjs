// The quarantine lane's reporter (CH-26, scripts/quarantine.mjs has the terms). Off unless INHOUSE_QUARANTINE=1 (the
// CI steps that run the full set): a targeted run, the 20 repeats an entry needs to come out, and a laptop run always
// fail on any failed test. When on, a run that failed only because live quarantine entries failed passes, and says so
// loudly; any other failed test, an error outside a test, or a quarantine file that breaks the terms keeps it failed.
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { liveQuarantine, quarantineHolds } from '../../scripts/quarantine.mjs'

const APP = fileURLToPath(new URL('../..', import.meta.url))
const FILE = fileURLToPath(new URL('../../quarantine.json', import.meta.url))

export default class QuarantineReporter {
  #failed = new Map()
  #errors = 0

  printsToStdio() {
    return false
  }

  onError() {
    this.#errors++
  }

  onTestEnd(test) {
    const id = `${relative(APP, test.location.file).split('\\').join('/')}:${test.location.line}`
    if (test.outcome() === 'unexpected') this.#failed.set(test.id, id)
    else this.#failed.delete(test.id)
  }

  onEnd(result) {
    if (process.env.INHOUSE_QUARANTINE !== '1' || result.status !== 'failed') return
    const failed = [...new Set(this.#failed.values())]
    let entries
    try {
      entries = liveQuarantine(FILE, new Date().toISOString().slice(0, 10), APP)
    } catch (err) {
      console.error(`quarantine: not applied. ${err instanceof Error ? err.message : err}`)
      return
    }
    if (!quarantineHolds(failed, entries, this.#errors)) return
    console.log(`quarantine: the run failed only on quarantined tests, so it passes. Each still has to be fixed by its expiry:`)
    for (const id of failed) {
      const e = entries.find(x => x.test === id)
      console.log(`  ${id} failed (quarantined until ${e.expires}, ${e.issue}, ${e.owner})`)
    }
    return { status: 'passed' }
  }
}
