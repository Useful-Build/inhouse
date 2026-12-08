// The login server's own words on a sign-in it refused (RFC 6749 section 4.1.2.1): its `error` code and a cut
// `error_description`, for the Admin's "Copy details" alone. Never shown on the page, logged, written to an audit line or
// given to the model. The route B callback (server/api/connect.ts) sends them only after the hub accepted the state.

/** A plain error code: letters, digits, `_`, `.` and `-` (every registered OAuth error is lower case and `_`). */
const CODE = /^[A-Za-z0-9_.-]{1,64}$/
/** RFC 6749's `error_description` characters: printable ASCII but `"` and `\`. */
const DESCRIPTION = /^[\x20\x21\x23-\x5b\x5d-\x7e]+$/
/** The most of a description kept. */
export const VENDOR_DETAIL_MAX = 300

export type VendorError = { error: string; description: string | null }

/**
 * The server's `error` and `error_description`, bounded: null when the code isn't a plain code; the description cut to
 * 300 characters and trimmed, and dropped whole when it has any character RFC 6749 doesn't allow.
 */
export function vendorError(error: string | null, description: string | null): VendorError | null {
  if (error === null || !CODE.test(error)) return null
  const cut = (description ?? '').slice(0, VENDOR_DETAIL_MAX).trim()
  return { error, description: cut.length > 0 && DESCRIPTION.test(cut) ? cut : null }
}
