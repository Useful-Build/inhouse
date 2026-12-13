# 0037. A previewed page works as a page: listed CDNs, storage in memory, downloads and dialogs

- Status: accepted, 2026-12-13 (Wasim, 13 Dec: "loosen it a bit without creating real risk; minimal risk is OK";
  issue #1772, milestone UI polish 2)
- Amends: the S-20 preview (`app/shared/files/safe-markup.ts`, route 172), which showed a page under the same
  no-network policy it's saved with

## Context

The agent's pages (dashboards, reports) show in the side panel and the Library's viewer, in a sandboxed frame under the
file's no-network policy. Much of what a generated page does broke there, silently:

| A page that... | What happened | Why |
|---|---|---|
| loads Chart.js, D3 or Tailwind from a CDN | no chart, no styles | `script-src 'unsafe-inline'` only |
| uses Google Fonts | fallback font | `style-src`, `font-src` have no host |
| reads `localStorage` or `sessionStorage` (a saved tab, a theme) | its script stops at that line | no `allow-same-origin`: the frame's origin is opaque, so the read throws |
| has an Export CSV button | nothing happens | no `allow-downloads` |
| calls `alert`, `confirm`, `prompt` or `print` | nothing happens (`confirm` is false) | no `allow-modals` |
| uses Alpine or Vue templates | nothing renders | no `'unsafe-eval'` |

Tabs, sort buttons, in-page `#` links, forms with their own script and links to a new tab already worked; nothing in
the panel covers the frame (only a handle drag turns its pointer off, until the drag ends).

## Decision

1. **The preview, not the file.** A page is still saved with the no-network stamp (`HTML_FILE_CSP`), and that's what a
   download carries, so a page opened from a disk loads and sends nothing. Route 172 swaps that stamp, where the save
   put it, for the preview's (`previewHtml`, `HTML_PREVIEW_STAMP`) and sends the same policy as its header. The stored
   bytes, the runner and the Worker's check of a runner's file don't change, so pages saved before this work too, and
   no rollout can refuse a save. A page with no stamp there keeps its own stricter policy.
2. **The preview's policy (`PAGE_CSP`)** is the file's, plus:
   - scripts, style sheets, fonts and pictures from `https://cdn.jsdelivr.net/npm/`, `https://unpkg.com`,
     `https://cdnjs.cloudflare.com` and `https://cdn.tailwindcss.com`; style sheets from `https://fonts.googleapis.com`
     and fonts from `https://fonts.gstatic.com`;
   - `'unsafe-eval'`;
   - `blob:` pictures and media.
   `connect-src` stays `'none'`: no fetch, XHR, WebSocket or beacon to any host, a listed one included. No frames,
   objects or worker addresses, no form posts, no `<base>`.
3. **The sandbox (`PAGE_SANDBOX`)** adds `allow-downloads` and `allow-modals`. Still never `allow-same-origin` (the
   preview is the app's own origin: the page would have the session) or any `allow-top-navigation`. The frame's
   attribute and the route's `sandbox` directive stay one constant.
4. **The preview's stamp** also sends no referrer (a CDN never learns the brand's address), keeps the WebRTC switch-off,
   gives a page whose storage read throws a Storage in its memory (gone when the page closes, shared with nothing), and
   keeps the new-tab rule for links, which now leaves a `download` link alone.
5. **The outside note** ("This page tried to load something from the internet that Inhouse blocks.") ignores an address
   under a listed source.
6. The demo's sample pages are kept in the preview's form, under the same headers (`public/_headers` `/library/*`).

## Risk argument

- **CDN loads are a way out, but a narrow one.** A page made from prompt-injected data could put what it holds in the
  path it asks a CDN for. That request reaches only the CDN operator, never the attacker, with no referrer and no app
  cookie. Reading it back needs the operator to publish it: jsDelivr publishes per-file hit counts for npm packages, so
  someone who publishes a package could learn a few bits a day from which of its files were asked for. unpkg, cdnjs,
  Tailwind and Google Fonts publish no per-request data; cdnjs hosts only libraries its maintainers review, and Tailwind
  and Google Fonts only their own files. jsDelivr is
  listed only under `/npm/`, so its GitHub mirror (`/gh/`) isn't. This is weaker than what the sandbox already allowed:
  with `allow-popups`, one click on a link sends anything the page holds to any host, in the new tab's address.
- **A CDN script is no stronger than the page.** It runs under the same sandbox and policy as the page's inline script,
  which is already arbitrary code. A compromised CDN file (as with polyfill.io) could do only what the page can.
- **`'unsafe-eval'`** guards a trusted page against injected strings. A previewed page is untrusted code already, so it
  opens nothing.
- **`blob:`** addresses are the page's own memory.
- **`allow-downloads`**: the page can only save what it holds (it can't fetch), and the person still opens the file
  themselves. It could offer a type the Library's kept types refuse, but a link to a new tab could already start a
  download from any host.
- **`allow-modals`**: the browser marks the dialog as an embedded page's. A `prompt()` asking for a password is no
  worse than a fake form drawn in the page, which `allow-forms` already allows, and what's typed has the same narrow
  ways out as above. A page that loops dialogs only annoys its own tab.
- **Storage in memory** keeps nothing and shares nothing: the app's own storage stays out of reach.

## What stays blocked, and why

`allow-same-origin` (the session), top navigation (the app's tab), `connect-src` to any host (a two-way channel and
POST bodies), every other host for every kind of load (a host the attacker reads), frames and objects (a whole other
document), form posts, `<base>`, WebRTC in the page's window, DNS prefetch.

## Consequences

- The agent's prompt still asks for self-contained pages: a download stays no-network, so a CDN page opened from a disk
  loses its CDN parts. Changing that is a prompt change (Lane 3, with evals).
- A library that needs more than this (its own data by fetch, a worker, WebAssembly, a map's tiles) still breaks.
- Adding a host is a new decision: it's an egress host on the milestone's Gate ledger.
