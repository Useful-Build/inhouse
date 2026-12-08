// Plain reasons a connection was refused. A fixed list of codes, so no secret and
// no server text can land in one: a refusal from detect or the check travels as `connect_refused: <reason>` (the hub's
// error text, errors.ts), and the product maps each code to one sentence (app/shared/connect-reasons.ts). A timeout and
// a refusal are different reasons. `refuse` takes only a listed code, so a request or response string can't be passed.
//
// Credit: the idea of a fixed reason list built so no secret value can land in it, and the plain wording of the
// reasons, follow Executor's `packages/sdk/src/implementation/oauth-diagnostics.ts` (commit d30f09c, release
// 2.0.0-beta.79; https://github.com/UsefulSoftwareCo/executor). The codes themselves are written for Inhouse's own
// detect and connection check. Executor's licence notice, kept as the MIT licence asks:
//
//   MIT License
//
//   Copyright (c) 2026 Rhys Sullivan
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of
//   the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
//   THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//   IN THE SOFTWARE.
//
// This file imports nothing: the product Worker type-checks it too (app/shared/connect-reasons.ts keeps its own list equal).
// `refuse` and `reasonOfHop` are in refusal.ts.

/** Every reason, in the order the product's list reads. Each is a lower-case code the product Worker also accepts. */
export const CONNECT_REASONS = [
  // The address the person pasted.
  'address_not_https',
  'address_not_public',
  'address_unresolved',
  'address_secret_query',
  // What answered instead of a tool.
  'firewall_page',
  'redirected',
  'not_mcp',
  // What the server's own sign-in details said.
  'metadata_address_refused',
  'metadata_unreadable',
  'metadata_mismatch',
  // How the tool itself answered.
  'list_unreadable',
  'timed_out',
  'unreachable',
  'answer_too_large',
  'rate_limited',
  'version_unsupported',
  'server_refused',
  'destination_refused',
  // The check.
  'credential_rejected',
  'open_without_credential',
  'anonymous_unproven',
  'settings_invalid',
  // A sign-in.
  'signin_changed',
  'issuer_mismatch',
  'no_client',
  'client_not_accepted',
  'signin_refused',
  // Setting it up (route 161's refusals, by the hub's fixed detail: server/api/tool-connections/kit.ts).
  'connections_cap',
  'slug_taken',
  'slug_reserved',
  'key_place_missing',
] as const

export type ConnectReason = (typeof CONNECT_REASONS)[number]

export const isConnectReason = (v: unknown): v is ConnectReason => typeof v === 'string' && (CONNECT_REASONS as readonly string[]).includes(v)
