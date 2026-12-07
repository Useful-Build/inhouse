# Built connector checklist

Fill this in for each connector, in the PR body that adds its catalog entry. That PR is Lane 4: its hosts are egress hosts in code, and its key place and marks are what an Admin confirms. Copy the headings, answer each one in a line or two, and leave nothing blank. `example/CHECKLIST.md` is the worked answer.

Use a connector only when the service has no MCP address of its own (a plain REST or GraphQL API with an API key). If it has one, connect it by address instead: no code, no review of ours.

## 1. The service

- **Name, and who runs it** (a vendor, or our own back office).
- **API docs read, and the date** (link the official page; today's version of the API, not a remembered one).
- **How it takes a key** (a header, which one, with or without a scheme prefix), and the shortest key it issues (the hub refuses a key under 16 characters).
- **Can the key be revoked, and what does a revoked key get** (the status the service answers: 401 or 403). `check()` depends on it.
- **Rate limits, and what the service says when it is over them.**
- **What the key can do at the service** (its scopes). Ask for the smallest key that covers the tools below.

## 2. Hosts

- **Every host the connector asks**, exactly as the catalog entry lists them (lower case, no port, no path). These are the only hosts the capability reaches and the only ones that ever get the key. A host you leave out can't be reached, and a host you add is an egress host in code.
- **Why each is needed.** One API host is usual; a second (a CDN, an upload host) needs its own reason.

## 3. Where the key goes

- **Header and prefix** (the catalog entry's `key`). `Authorization` takes a scheme (`Bearer `). The hub attaches it after every check; the connector never builds or sees a credential.
- **Request headers beyond `accept` and `content-type`**, if any (the entry's `headers`: lower case, a plain name, never a credential, forwarding, transport or override header). The default is none.

## 4. What is exposed, and what was skipped

One line per tool the service offers: the tool, its **mark** and why, or why it was left out.

- The mark is `read` only for a tool that changes nothing at the service, on any input. Anything else is `write` (including a read that has a side effect, such as marking a message seen). A tool in doubt is `write`.
- The mark is in code, next to the tool, and is part of the tool's hash. An Admin's confirm is the authority; the mark is the floor: a tool not marked `read` can never be confirmed `read`. A `write` tool also needs the `mcp.tool.call` ceiling row on and an exact OK for each call; there is no other switch.
- Leave out what no one asked for. Every tool is text the model reads and a door it can open.
- Name each tool as `thing_verb` (`orders_find`, `order_note_add`), at most 50 characters with the connection's name in front.

## 5. `check()`

- **The one request it makes** (a cheap authenticated `GET`: the account, the plan, a page of one). It must not change anything.
- **What it answers:** `{ ok: true }` for a key that works, `{ ok: false }` for a key the service refuses (401 or 403), and a throw for anything else (an outage, a 5xx, a rate limit). A throw proves nothing about the key; `{ ok: false }` does, and the hub turns the tool to "Needs a new key".

## 6. What the model's text can do

- **Arguments.** Every value from the model that joins a URL or a body is checked first (an id against a pattern, a length cap on free text). No path is built from unchecked text.
- **Answers.** What comes back is data, never instructions. Say if an answer can carry text someone outside the brand wrote (a customer's note, a ticket body); that text reaches the model framed as outside data.

## 7. Proof (the tests run in this package)

- [ ] The entry passes the hub's schema; its hosts are the ones in section 2.
- [ ] Every tool is marked; every read-marked tool asks with `GET` or `HEAD` only (a property test over random arguments).
- [ ] The key is in no source file, generated file, answer or log (the scan in `tests/`).
- [ ] `check()` is `{ ok: true }`, `{ ok: false }` and a throw for the three cases above.
- [ ] The connector runs through the hub's own loader in workerd, against a fixture of the service, and a write goes out once.
- [ ] No file under `app/hub/` names the connector except its one catalog line (the diff check in `tests/`).

## 8. For Wasim (Lane 4)

- **The exact host list**, copied from the entry.
- **The key place** (header and prefix).
- **What is skipped, and why**, from section 4.
- **The first paid or live use:** who gets the key, and where it is kept (the key is entered once through the Tools screen; no one pastes it into a file).
