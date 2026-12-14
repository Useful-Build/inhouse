// What a sign-in will ask for, in plain words, before anyone registers an app or leaves for the login page. The scopes
// are the login server's own strings (detect's answer, at most 40 scope tokens): never markup or a link, and only the
// ones a table here knows are put into words. A login server's scope names are its own, so a table is used only for its
// login host. Any scope it doesn't know shows as it is spelled, in monospace, and the summary stays neutral.

/** One scope in words: `item`, its line in the full list; `does`, what signing in lets Inhouse do (the summary's bold part). */
type ScopeWords = { item: string; does: string; weight: number }

const GITHUB: Record<string, ScopeWords> = {
  repo: { item: 'Private repositories', does: 'read and change your repositories, private ones too', weight: 100 },
  delete_repo: { item: 'Deleting repositories', does: 'delete your repositories', weight: 110 },
  public_repo: { item: 'Public repositories', does: 'read and change your public repositories', weight: 60 },
  'repo:status': { item: 'Commit statuses', does: 'read and set commit statuses', weight: 20 },
  repo_deployment: { item: 'Deployments', does: 'read and change deployments', weight: 25 },
  'repo:invite': { item: 'Repository invitations', does: 'accept repository invitations', weight: 15 },
  security_events: { item: 'Security alerts', does: 'read and change security alerts', weight: 40 },
  workflow: { item: 'Actions workflows', does: 'change your Actions workflows', weight: 70 },
  'admin:org': { item: 'Organizations and teams', does: 'manage your organizations and teams', weight: 90 },
  'write:org': { item: 'Organizations and teams', does: 'change your organizations and teams', weight: 50 },
  'read:org': { item: 'Organizations and teams', does: 'read your organizations and teams', weight: 10 },
  'admin:repo_hook': { item: 'Repository webhooks', does: 'manage repository webhooks', weight: 45 },
  'write:repo_hook': { item: 'Repository webhooks', does: 'change repository webhooks', weight: 35 },
  'read:repo_hook': { item: 'Repository webhooks', does: 'read repository webhooks', weight: 5 },
  'admin:org_hook': { item: 'Organization webhooks', does: 'manage organization webhooks', weight: 45 },
  project: { item: 'Projects', does: 'read and change your projects', weight: 30 },
  'read:project': { item: 'Projects', does: 'read your projects', weight: 5 },
  gist: { item: 'Gists', does: 'read and change your gists', weight: 20 },
  notifications: { item: 'Notifications', does: 'read your notifications', weight: 5 },
  'write:discussion': { item: 'Discussions', does: 'read and change team discussions', weight: 20 },
  'read:discussion': { item: 'Discussions', does: 'read team discussions', weight: 5 },
  'write:packages': { item: 'Packages', does: 'publish packages', weight: 30 },
  'read:packages': { item: 'Packages', does: 'read packages', weight: 5 },
  'delete:packages': { item: 'Deleting packages', does: 'delete packages', weight: 40 },
  user: { item: 'Your profile', does: 'read and change your profile', weight: 25 },
  'read:user': { item: 'Your profile', does: 'read your profile', weight: 3 },
  'user:email': { item: 'Your email addresses', does: 'read your email addresses', weight: 3 },
  'user:follow': { item: 'Who you follow', does: 'follow and unfollow people', weight: 5 },
  codespace: { item: 'Codespaces', does: 'manage your codespaces', weight: 40 },
  'admin:public_key': { item: 'SSH keys', does: 'manage your SSH keys', weight: 60 },
  'write:public_key': { item: 'SSH keys', does: 'add SSH keys', weight: 50 },
  'read:public_key': { item: 'SSH keys', does: 'read your SSH keys', weight: 3 },
  'admin:gpg_key': { item: 'GPG keys', does: 'manage your GPG keys', weight: 50 },
  'write:gpg_key': { item: 'GPG keys', does: 'add GPG keys', weight: 40 },
  'read:gpg_key': { item: 'GPG keys', does: 'read your GPG keys', weight: 3 },
}

/** OAuth's own scopes: the same at every login server. */
const ANY: Record<string, ScopeWords> = {
  offline_access: { item: 'Staying signed in', does: 'stay signed in', weight: 1 },
}

/** The tables by login host. Only GitHub's today: it's the login server that needs the team's own app. */
const BY_HOST: Record<string, Record<string, ScopeWords>> = { 'github.com': GITHUB }

const wordsFor = (host: string | null, scope: string): ScopeWords | null => {
  const table = host !== null && Object.hasOwn(BY_HOST, host) ? BY_HOST[host]! : null
  if (table !== null && Object.hasOwn(table, scope)) return table[scope]!
  return Object.hasOwn(ANY, scope) ? ANY[scope]! : null
}

/** One line of the full list: plain words when the table knows the scope, else the scope as the server spells it. */
export type ScopeLine = { text: string; raw: boolean }

/**
 * The full list, one line per scope in the server's order. Two scopes the table words the same (`read:org` and `write:org`)
 * show once.
 */
export function scopeLines(host: string | null, scopes: readonly string[]): ScopeLine[] {
  const seen = new Set<string>()
  const out: ScopeLine[] = []
  for (const s of scopes) {
    const w = wordsFor(host, s)
    const line = w === null ? { text: s, raw: true } : { text: w.item, raw: false }
    const key = `${line.raw ? 'r' : 'w'}:${line.text}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(line)
  }
  return out
}

/**
 * The one sentence before See all: the strongest scope the table knows in bold and how many lines more, or, with none it
 * knows, a neutral count. Null when nothing is asked.
 */
export function scopeSummary(host: string | null, scopes: readonly string[]): { lead: string; strong: string | null; tail: string; count: number } | null {
  const lines = scopeLines(host, scopes)
  if (lines.length === 0) return null
  const known = scopes.map(s => wordsFor(host, s)).filter((w): w is ScopeWords => w !== null)
  const n = lines.length
  if (known.length === 0) return { lead: `Signing in asks for ${n} ${n === 1 ? 'permission' : 'permissions'}.`, strong: null, tail: '', count: n }
  const top = known.reduce((a, b) => (b.weight > a.weight ? b : a))
  const more = n - 1
  return { lead: 'Signing in lets Inhouse ', strong: top.does, tail: more === 0 ? '.' : `, and ${more} more.`, count: n }
}
