// Where this tab keeps its helpers' colours for a reload (crew.ts), with the member whose tools they name. Apart from crew.ts
// because sign-out and sign-in clear them, and crew.ts loads only with a helper row.
export const CREW_KEY = 'inhouse.ui.crew'

/** What was kept, by the id in each connection's calls; empty when it's another member's or can't be read. */
export function savedCrew(member: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(sessionStorage.getItem(CREW_KEY) ?? 'null') as { member?: unknown; kinds?: unknown } | null
    return raw?.member === member && typeof raw.kinds === 'object' && raw.kinds !== null ? raw.kinds as Record<string, unknown> : {}
  } catch (e) {
    console.warn("Inhouse: could not read the helpers' kept colours.", e)
    return {}
  }
}

/** The member signed in, once known: colours kept for anyone else go. A sign-out in another tab can't reach this tab's storage. */
export function dropOtherCrew(member: string): void {
  if (Object.keys(savedCrew(member)).length === 0) sessionStorage.removeItem(CREW_KEY)
}
