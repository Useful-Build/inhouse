# Connector kit

How to add a **built connector**: a tool for a service that has an API key but no MCP address. (A service with an MCP address needs no code: paste the address in the Tools screen.)

A built connector is one plain JavaScript module. The hub loads it in a Dynamic Worker with **no network** and gives each call one capability, `out.fetch(url, init)`, which checks the host, the method and the headers against the connector's catalog entry, attaches the key itself and sends. The connector never sees or builds a credential.

| File | What it is |
|---|---|
| `template/connector.js` | The starting point. Copy it, replace the `REPLACE` lines. |
| `CHECKLIST.md` | What to answer in the PR body that adds a connector (hosts, key place, tools and their marks, `check()`). |
| `example/connector.js` | The worked example, for the REST fixture (`app/test/upstreams/rest/`). |
| `example/CHECKLIST.md` | The checklist, filled in for the example. |
| `example/entry.ts` | Its catalog entry: id, hosts, key place, and the module's text as `source`. |
| `example/source.ts` | Generated from `connector.js` by `npm run build` (`CONNECTOR_SOURCE`). Don't edit. |
| `tests/` | The kit's tests (below). |

## The module

```js
export function listTools() { /* [{ name, description, inputSchema, mark: 'read' | 'write' }] */ }
export async function callTool(name, args, out) { /* the tool's JSON result */ }
export async function check(out) { /* { ok: true } | { ok: false } | throw */ }
```

Keep the mark beside the code (one table), ask with `GET` on every read, check each value from the model before it joins a URL, and let a failed request throw. The hub refuses a request off the entry's host list, a `POST` on a read, a header the entry doesn't declare and an answer that echoes the key, and it fails the whole call when you try.

## Adding a connector

1. Copy `template/` to `app/connector-kit/<name>/`, write the module, add an entry file like `example/entry.ts`, and run `npm run build` (it writes `source.ts` for every folder here that has a `connector.js`).
2. Answer `CHECKLIST.md` in the PR body. Lane 4: its hosts are egress hosts in code, so Wasim confirms the host list.
3. Add the entry to `BUILT_CONNECTORS` in `app/hub/connections/connector.ts`: one line. Nothing else under `app/hub/` changes (a test checks that the hub names no connector).
4. Run the kit's tests (below) against a fixture of the service.

## Tests

No dependency of its own: the kit's tests run on the hub's toolchain, from `app/hub`:

```
cd app/hub && npm run test:node -- connector-kit      # the rules, in plain Node
cd app/hub && npm run test:workers -- connector-kit   # the real loader and hub, in workerd (CI runs it)
cd app/connector-kit && npm run check:source          # the generated file matches the module
```

The example is in the **test build only** (`app/hub/testing/connectors.ts`); the deployable catalog is empty until a real connector's PR adds one. The hub bundle scan fails a deployable bundle that carries `example/`, `template/`, `tests/` or `scripts/` from here, or the fixtures' domain; a real connector's own folder (`<name>/`) is what a deployable bundle may carry.
