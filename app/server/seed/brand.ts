// The invented brand the test build is seeded with. Invented names, `example.test` emails and
// made-up Access subjects only. The mint helper signs these subjects and emails in; nothing here is a secret.

export interface SeedPerson {
  /** The Access `sub` the test issuer mints for this person. */
  subject: string
  email: string
  name: string
  title: string
  role: 'member' | 'admin'
}

/** People who have signed in: an Admin and two Members (Dana has personal settings). */
export const SEED_PEOPLE = {
  admin: { subject: 'seed-subject-sam', email: 'sam@example.test', name: 'Sam Mercer', title: 'Head of Ops', role: 'admin' },
  dana: { subject: 'seed-subject-dana', email: 'dana@example.test', name: 'Dana Kim', title: 'Finance', role: 'member' },
  leo: { subject: 'seed-subject-leo', email: 'leo@example.test', name: 'Leo Park', title: 'Customer service', role: 'member' },
} as const satisfies Record<string, SeedPerson>

/** An invite nobody has accepted yet (no subject: signing in with this email binds it). */
export const SEED_INVITE = { email: 'priya@example.test', name: 'Priya Shah', title: 'Marketing', role: 'member' } as const

/** The brand's zone. */
export const SEED_TZ = 'America/New_York'

/** The settings the seed writes: [scope, key, value, who writes it]. */
export const SEED_SETTINGS = [
  ['brand', 'b:name', 'Northline Outdoor', 'admin'],
  ['brand', 'g:tz', SEED_TZ, 'admin'],
  ['brand', 't:websearch', true, 'admin'],
  ['brand', 's:cap', '$320', 'admin'],
  ['brand', 's:currency', 'USD ($)', 'admin'],
  // WebFetch reaches only listed hosts, which an Admin lists: the test build's WebFetch scenario reads example.com (IANA's example domain).
  ['brand', 't:webfetch', 'example.com', 'admin'],
  ['technical', 'stage', 'Watch', 'admin'],
  ['technical', 'tm:fable:effort', 'High', 'admin'],
  ['personal', 'g:theme', 'Dark', 'dana'],
  ['personal', 'm:learn', true, 'dana'],
] as const

/** The store check the seeded brand already had, which keeps its first check from starting by itself (seed.ts). */
export const SEED_CHECK_SLOT = 'seed-store-check'
