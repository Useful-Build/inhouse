// The request header a warm runner adds to a files-route GET when the file is over its restore budget: it can keep its
// copy only if the Worker answers 304 (a binary file of exactly those bytes). Anything else is answered 204 with no body,
// so a text file is never read or captured just to be refused afterwards. Forwarded by the runner's proxy.
// On the listing (`GET /files/`) it asks the same question for every file at once: the Worker then names the `sha256` of
// each file nothing is captured from for the leak check (never a text file or an image), and a copy of exactly those bytes
// may be kept without asking for it. The request asks for the field, so it needs no protocol version gate: a Worker that
// doesn't know the question answers the plain listing, and a runner that doesn't ask never gets a field its strict schema
// would refuse. The hash only ever saves a request, so one that isn't a SHA-256 reads as none (`FileListing`'s `catch`)
// and that file is asked for: it can't fail the whole restore. Every other field of the listing stays strict.
export const PROBE_HEADER = 'x-inhouse-probe'
