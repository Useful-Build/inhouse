// Settings, for the real targets: the seeded Admin's own and the brand's, as the suite's fixtures name them. The keys are
// ones the Admin may write (a personal key, the default model's label, the brand's time zone).
import type { Fixtures } from '../../targets'
import { SEED_SETTINGS } from '../../../../../server/seed/brand'
import type { Signer } from './me'

/**
 * One text setting, one switch, a second setting, and a key with three values. The text setting is the default model's label
 * (`g:mode`, technical, free text): the one free-text key the Admin may write that the seed leaves unset and `read()` never
 * shows (the brand's name `b:name` is seeded and is `meta.brand.name`). The switch and the second are personal, the last the
 * brand's.
 */
export const settingFixtures = {
  toggleKey: 'm:learn',
  settingKey: 'g:mode',
  settingValue: 'Ops Alerts Co',
  otherSetting: { key: 'g:lang', value: 'Français' },
  choices: { key: 'g:tz', values: ['Europe/London', 'America/Chicago', 'Australia/Sydney'] as [string, string, string] },
} satisfies Pick<Fixtures, 'toggleKey' | 'settingKey' | 'settingValue' | 'otherSetting' | 'choices'>

/**
 * Puts what the cases write back: the seeded Admin's personal settings to unset (the name is the member's own and stays),
 * the text setting to unset, and the brand key the fixtures use to the seed's value (unset when the seed has none). A case
 * that saved one would otherwise start the next with it. Other brand and technical keys aren't written by any case, so
 * they aren't touched.
 */
export async function resetSettings(s: Signer): Promise<void> {
  const list = (scope: string) => listSettings(s, scope)
  /**
   * Puts `key` to `value` at `rev`. A 409 means the key was written after the list was read: the rev is read again and the
   * put made at that one (at most 3 puts). Never the listed rev twice: a case that timed out can still land one last write
   * after its test ended, and that 409 failed the next test's reset.
   */
  const put = async (scope: string, key: string, value: unknown, rev: number) => {
    for (let pass = 1; ; pass++) {
      const done = await s.api('admin', 'PUT', `/api/settings/${scope}/${encodeURIComponent(key)}`, { value, ifRev: rev })
      if (done.status < 300) return
      if (done.status !== 409 || pass === 3) throw new Error(`The real contract target couldn't put ${key} back: ${done.status} (put ${pass} of 3)`)
      const now = (await list(scope)).find(r => r.key === key)
      if (!now) throw new Error(`The real contract target couldn't put ${key} back: 409, and the ${scope} settings no longer list it`)
      if (now.value === value) return
      rev = now.rev
    }
  }
  const logo = await s.api('admin', 'DELETE', '/api/brand/logo')
  if (logo.status >= 300) throw new Error(`The real contract target couldn't take the logo off: ${logo.status}`)
  const [personal, technical, brand] = await Promise.all([list('personal'), list('technical'), list('brand')])
  for (const rec of personal) {
    if (rec.value !== null && rec.key !== 'g:name') await put('personal', rec.key, null, rec.rev)
  }
  for (const rec of technical) {
    if (rec.key === settingFixtures.settingKey && rec.value !== null) await put('technical', rec.key, null, rec.rev)
  }
  const seeded = (key: string) => SEED_SETTINGS.find(([scope, k]) => scope === 'brand' && k === key)?.[2] ?? null
  for (const rec of brand) {
    if (rec.key === settingFixtures.choices.key && rec.value !== seeded(rec.key)) await put('brand', rec.key, seeded(rec.key), rec.rev)
  }
}

/** One scope's setting records, read as the seeded Admin. */
async function listSettings(s: Signer, scope: string): Promise<{ key: string; value: unknown; rev: number }[]> {
  const r = await s.api('admin', 'GET', `/api/settings/${scope}`)
  if (r.status !== 200) throw new Error(`The real contract target couldn't read the ${scope} settings: ${r.status}`)
  return (r.json as { items: unknown }).items as { key: string; value: unknown; rev: number }[]
}

/**
 * A setting written by a second session of the seeded Admin, which the client under test doesn't know of: the key's
 * current rev read, then a write at that rev (the request a second client would send). Two requests: a second `HttpAgent`
 * first loads all twenty of its reads, about 20 extra requests per stale write, which kept the stale-write property near
 * its 25 s limit on a busy runner. Fails loud on any refusal, as the client's own write would reject.
 */
export async function setSettingElsewhere(s: Signer, scope: string, key: string, value: string | boolean | null): Promise<void> {
  const rev = (await listSettings(s, scope)).find(r => r.key === key)?.rev ?? 0
  const done = await s.api('admin', 'PUT', `/api/settings/${scope}/${encodeURIComponent(key)}`, { value, ifRev: rev })
  if (done.status >= 300) throw new Error(`The real contract target couldn't change ${key} elsewhere: ${done.status} ${JSON.stringify(done.json)}`)
}
