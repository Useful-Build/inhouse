// Which host names WebFetch can never reach, in one place: the runner refuses them at setup (runner/src/guards/options.ts,
// a refused one fails every turn), and the Settings list and the protocol's `Hostname` refuse them at save, so an Admin
// can't save a list that bricks the brand's turns. No imports: the settings table and the client use it too.

/** Names that always mean this container, whatever its interfaces say. */
export const LOCAL_NAMES = ['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']
/**
 * Suffixes of names that never mean the public web: the reserved local ones, the private ones RFC 6762 (appendix G)
 * lists as in common use inside networks, `.localdomain` (the default domain many resolvers and DHCP servers hand out)
 * and a cluster's service names (`*.svc`; `*.cluster.local` ends in `.local`).
 * A public-looking name that resolves to a private address is the sandbox proxy's to stop (PR B's probe).
 */
export const LOCAL_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.home.arpa', '.lan', '.intranet', '.private', '.corp', '.home', '.svc']

/** A name with no dot, or one of the local names or suffixes. */
export const isLocalHostName = (host: string): boolean =>
  !host.includes('.') || LOCAL_NAMES.includes(host) || LOCAL_SUFFIXES.some((s) => host.endsWith(s))

/**
 * Labels with `--` in the third and fourth places are reserved (RFC 5891), and whether the URL parser accepts an
 * invalid `xn--` one (`xn--a`) differs between Node versions, so the runner refuses them all itself rather than depend
 * on the parser. A host with non-ASCII letters (punycode) isn't reachable for now.
 */
export const hasReservedLabel = (host: string): boolean => host.split('.').some((label) => label.slice(2, 4) === '--')
