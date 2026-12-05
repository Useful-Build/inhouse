// The request header a warm runner adds to a files-route GET when the file is over its restore budget: it can keep its
// copy only if the Worker answers 304 (a binary file of exactly those bytes). Anything else is answered 204 with no body,
// so a text file is never read or captured (S-18) just to be refused afterwards (#916). Forwarded by the runner's proxy.
export const PROBE_HEADER = 'x-inhouse-probe'
