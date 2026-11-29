# Checklist for the worked example (`fixture-rest`)

The example connects the fixture REST API (`app/test/upstreams/rest/server.ts`): a small back-office API with orders and notes, no MCP address, an invented key. It is the kit's proof, not a real service: its host exists in the test build only.

## 1. The service

- **Name, and who runs it:** the fixture back office, invented for tests (`rest.mcp-fixtures.example.com`, which isn't a real host).
- **API docs read, and the date:** the fixture's own header (`test/upstreams/rest/server.ts`), 2026-11-29. A real connector links the vendor's official page.
- **How it takes a key:** `Authorization: Bearer <key>`. The fixture's key is 23 characters (the floor is 16).
- **Revocation:** a revoked key gets 401 with a `WWW-Authenticate` header; the fixture can revoke it on request (the test hook), which is how "Needs a new key" is shown.
- **Rate limits:** none in the fixture.
- **What the key can do:** everything in the fixture (it has one level).

## 2. Hosts

- `rest.mcp-fixtures.example.com`. The only host the example asks. It exists in the test build only, so no egress host is added to a deployable build.

## 3. Where the key goes

- Header `Authorization`, prefix `Bearer `. The connector builds no credential (a test checks its source for one).
- Extra request headers: none declared. It sets `accept` and, on the write, `content-type`, which every connector may.

## 4. What is exposed, and what was skipped

| Tool | Mark | Why |
|---|---|---|
| `orders_find` | read | `GET /orders?query=`: lists matching orders, changes nothing. |
| `order_fetch` | read | `GET /orders/:id`: one order, changes nothing. |
| `order_note_add` | write | `POST /orders/:id/notes`: adds a note everyone on the order can see. |

Skipped: the fixture has no other endpoints. A real service's skipped tools go here with a reason (a refund, a delete, an export).

## 5. `check()`

- One `GET /me` (the account and plan). `{ ok: true }` on 200, `{ ok: false }` on 401 or 403, a throw on anything else (a 503 says nothing about the key).

## 6. What the model's text can do

- `id` must match `^[a-z0-9-]{1,40}$` before it joins a path; `text` is 1 to 2000 characters; `query` is encoded. A bad value throws before any request.
- Answers: an order holds a customer email (an invented address). It reaches the model framed as outside data, like every connection's answer.

## 7. Proof

- [x] The entry passes the hub's schema; the one host is the fixture's (`tests/example.test.ts`).
- [x] Every tool is marked; every read-marked tool only asks with GET or HEAD over 300 random argument sets (`tests/example.test.ts`).
- [x] The key is in no kit file, generated file or answer; no module builds a credential header (`tests/example.test.ts`, `tests/example.workers.test.ts`).
- [x] `check()` is true, false and a throw for a good key, a revoked key and a 503 (`tests/example.test.ts`).
- [x] Through the hub's loader in workerd against the fixture: prepare, key, check, tools, floor, read, one write, revoke (`tests/example.workers.test.ts`); through the product's routes and chat (`e2e/api/connector-kit.spec.ts`, `mcp-writes.spec.ts`).
- [x] No file under `app/hub/` names the example except its one catalog line, `hub/testing/connectors.ts` (`tests/example.test.ts`).

## 8. For Wasim (Lane 4)

- **Host list:** `rest.mcp-fixtures.example.com` (the test fixture's only; test build only).
- **Key place:** `Authorization`, `Bearer `.
- **Skipped:** nothing (the fixture offers three endpoints).
- **Live use:** none. A real connector's PR adds its own entry to `BUILT_CONNECTORS` and its own list.
