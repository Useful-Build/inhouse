// The two named provider profiles (Stage 1 M4-O3, N41), both Microsoft's identity platform v2.0.
//
// - E8: `https://login.microsoftonline.com/common/v2.0` and `/organizations/v2.0` publish the issuer
//   `https://login.microsoftonline.com/{tenantid}/v2.0` (read live on 2026-11-29; `/consumers/v2.0` publishes a
//   concrete issuer, so it needs no profile). A tenant id there is a GUID.
//   Entra's shared document doesn't advertise `authorization_response_iss_parameter_supported`, and the hub requires
//   `iss` on this branch, so a real E8 sign-in completes only if Entra sends `iss`; otherwise it waits for Stage 2's
//   `tid` check (#811).
// - E9: the v2.0 endpoints answer `invalid_target` when `resource` is sent (they take scopes instead).
//
// Credit: rows E8 and E9 and their reactions are carried over from Executor's
// `packages/sdk/src/implementation/oauth-protocol.ts` (lines 543 to 549 and 783 to 791 at commit d30f09c, release
// 2.0.0-beta.79; https://github.com/UsefulSoftwareCo/executor). Executor's licence notice, kept as the MIT licence asks:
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
import type { NoResourceProfile, TemplateIssuerProfile } from './index'

/** A tenant id as Microsoft writes it in an issuer: a lower-case GUID (an upper-case confirm could never match `iss`). */
export const GUID_TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const MICROSOFT_ENTRA_TEMPLATE_ISSUER: TemplateIssuerProfile = {
  id: 'microsoft-entra-template-issuer',
  exception: 'E8',
  origin: 'https://login.microsoftonline.com',
  templates: ['/{tenantid}/v2.0'],
  shared: ['common', 'organizations'],
  tenant: GUID_TENANT,
}

export const MICROSOFT_V2_NO_RESOURCE: NoResourceProfile = {
  id: 'microsoft-v2-no-resource',
  exception: 'E9',
  origin: 'https://login.microsoftonline.com',
  issuers: ['/{tenantid}/v2.0'],
  tenant: GUID_TENANT,
}
