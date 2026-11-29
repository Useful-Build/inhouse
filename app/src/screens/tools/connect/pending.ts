// The connection a sign-in is for, across the trip to the tool's login page (Stage 1 M4-U1). The login's return lands on
// `/tools/mcp?connected=1` (the callback names a connector by what comes before the colon of its account id), which holds no
// slug; this page leaves the id here, in the browser's session, just before it goes, and reads it once on the way back.
// App.tsx reads it at boot, in the entry: this file imports nothing, so the connect page's code stays out of Today's first load.
const KEY = 'inhouse.connect-pending'

/** Remembers which connection the sign-in is for. A browser that won't store it just loses the way back to the page: the Tools list shows the tool. */
export function rememberPending(id: string): void {
  try { sessionStorage.setItem(KEY, id) } catch (e) { console.warn('Inhouse: could not remember the connection across the sign-in.', e) }
}

/** Forgets it: the sign-in didn't start. */
export function forgetPending(): void {
  try { sessionStorage.removeItem(KEY) } catch (e) { console.warn('Inhouse: could not forget the connection the sign-in was for.', e) }
}

/** The slug of the connection the sign-in was for, once; null when none was remembered. */
export function takePending(): string | null {
  try {
    const id = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return /^mcp:([a-z][a-z0-9]{1,23})$/.exec(id ?? '')?.[1] ?? null
  } catch (e) {
    console.warn('Inhouse: could not read the connection the sign-in was for.', e)
    return null
  }
}
