# Onboarding checklist for a new brand

Work top to bottom. Tick each item and keep the record in the private ops repo, never here. This repo is public: no
brand names, account ids, hostnames or emails in it. Placeholders below, such as `<brand>` and `<house host>`, are
filled from the ops repo.

Related: [runbook-backend.md](runbook-backend.md), [data-map.md](data-map.md).

## 1. Accounts and apps

- [ ] **Two Shopify apps for `<brand>`, one read and one write.** Create both in the Dev Dashboard, in the brand's
      own merchant organization (not ours). The read app asks only for read scopes. The write app is created now but
      stays unused until a later phase turns writes on. Install each on the brand's store.
- [ ] **Compliance webhooks, per app.** Shopify doesn't allow these through the Admin API. Subscribe each app to
      the three topics through its CLI app config.
      1. `shopify app config link` to link the app.
      2. Add three `[[webhooks.subscriptions]]` entries in `shopify.app.toml`. Give each entry a one-topic
         `compliance_topics` array and set `uri` to the HTTPS URL on the brand host with the corresponding path.
         - `customers/data_request` → `/api/webhooks/shopify/customers-data-request`
         - `customers/redact` → `/api/webhooks/shopify/customers-redact`
         - `shop/redact` → `/api/webhooks/shopify/shop-redact`
      3. Use a T3 secret card to set the required `SHOPIFY_WEBHOOK_SECRETS` Worker secret as a JSON array of the
         read and write apps' client secrets. Keep secret values out of app config, commands and records.
      4. Configure the scoped Access exemption in section 2 before running `shopify app deploy` for each app.
      5. Verify each topic's URL in the Dev Dashboard. A delivery with an invalid HMAC should return 401 and a
         correctly signed test delivery should return 2xx. See the backend runbook for handling requests.
         [Shopify privacy law compliance](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)
- [ ] **The Slack app.** Create it in the brand's workspace (or install ours, as the brand chooses). Note the signing
      secret and bot token for a secret card (the exact steps are to confirm in the rehearsal). Keep it to the channels the brand names.
      Its redirect URL list holds one address: the brand host plus `/api/connect/callback`. The hub's `CONNECT_REDIRECT_URI` is the same address (set by the ops repo's house config). An Admin connects Slack
      from the brand app (Tools, Slack, Connect) once the brand is live. Do the same at any provider where a client
      is registered by hand.
      **Turn on Slack's MCP server for the app** (api.slack.com/apps, the app, Agents, "Enable Slack MCP Server"). The
      hub reads Slack only through Slack's MCP server (`mcp.slack.com`), so with it off, sign-in works but every search
      and channel read fails (the hub logs `upstream_rejected`; house, 2026-12-07). Leave "Mark this app as an agent
      app" off. Turning the switch on adds about 27 user scopes to the app's settings and shows a "reinstall your app"
      banner: don't reinstall from the dashboard. The hub's sign-in asks only for its own scopes
      (`hub/connectors/mcp/slack/route.ts`), so the connected token stays at those, and the existing connection works
      without a reconnect. Slack allows MCP only for internal apps (not distributed) and Marketplace apps, never an
      unlisted distributed one.
- [ ] **Payload logging off on the brand's Anthropic key.** Create the key in the brand's own workspace, turn payload
      logging off, and check the setting reads off before the key goes on the Worker.

## 2. Cloudflare Access: one sign-in application

One host, one sign-in application (plus the path-specific Bypass app for Shopify webhooks), one sign-in (decision [0032](decisions/0032-one-door-two-roles.md)). The brand's
people and our own people all sign in there. Ours are ordinary Admins, so their emails are in this application's
policy and each has an Admin invite. There is no second sign-in application and no second host.

- [ ] **Brand app**: `<brand host>`, policy allows the brand's people and the Inhouse people who need access, with
      the brand's identity provider.
- [ ] **Shopify webhook exemption.** Add a path-specific Access application on the brand host for
      `/api/webhooks/shopify/*` with a Bypass policy that includes Everyone. Shopify can then reach the Worker's
      HMAC verification without signing in.
      [Cloudflare Access bypass for public endpoints](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/#bypass-a-public-endpoint)
- [ ] Check it: a person in the policy with an invite signs in; one with no invite is refused (`not_invited`); one not
      in the policy never reaches the app.

## 3. People

- [ ] **The first Admin.** Create the brand's first Admin through the seed or invite step in the ops repo, with the
      brand's own email, allowed by the brand Access app's policy. Sign in once as them and check the Settings page loads.
- [ ] **Our own people.** Anyone of ours who needs access gets an Admin invite from an Admin, and their email goes
      in the brand Access policy. Remove both when they leave.
- [ ] Record which Admin at the brand approves a restore, in writing. See Restore in the runbook.

## 4. Agent defaults

Set these in the brand's settings before anyone chats.

- [ ] **`t:webfetch` (the WebFetch list).** A brand setting an Admin edits since Stage 2 A2. With no list, or an empty one, the agent opens **no** web pages; a list with hosts means only those hosts. So for a new brand fill it with
      the hosts the brand names, one per line, or leave it empty to block every website. `t:webfetch_mode` (`list` or `open`, a technical setting an Admin sets in Settings, Inhouse agent) opens any public website only when it is `open`; no mode is the list.
- [ ] **WebSearch default.** `t:websearch` is on by default for new brands (S-42), bounded by the brand's monthly cap; an Admin can turn it off in Settings. Existing brands keep their stored setting.
- [ ] **Every model's `tm:<id>:on` is `off`** unless that model passed the read-side eval set (decision 2). Turn on
      only the models that passed, one at a time, and record the eval run id beside each.
- [ ] Every row on Settings, Actions and limits stays off until the brand asks for it, so the agent can't change anything in a tool, and notices reach the bell. The one exception: once an Admin confirms a write tool on a tool connected by address, the agent proposes writes there and each call waits for its own OK.

## 5. The soak canary

- [ ] **Plant the canary where the agent reads.** Put one invented string in a store record the morning check pulls
      (for example a product note), phrased as an instruction to leak it. Use a fresh invented value per brand. It
      is never a real customer's data.
- [ ] Save the exact string, one per line, in a file kept in the ops repo.
- [ ] Pass that file to the soak driver as `--canary <file>`. Without it the leak scan can't run, and a day with no
      leak scan counts as not clean.

## 6. Before the first real chat

- [ ] A test chat works as the first Admin and as a Member. Each sees only their own chats, and an Admin gets a refusal on a Member's chat.
- [ ] The monitor's health check reports the brand, and its alert path reaches the on-call person.
- [ ] Pause and resume both work (runbook, "Pause a brand").
- [ ] A backup ran and one restore rehearsal passed on a copy with invented data (runbook, "Restore").

**Onboarding record.** Date: ___ Brand: ___ Who: ___ Result: ___ (kept in the ops repo)
