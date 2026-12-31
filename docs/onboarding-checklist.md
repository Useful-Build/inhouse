# Onboarding checklist for a new brand

Work top to bottom. Tick each item and keep the record in the private ops repo, never here. This repo is public: no
brand names, account ids, hostnames or emails in it. Placeholders below, such as `<brand>` and `<house host>`, are
filled from the ops repo.

Related: [runbook-backend.md](runbook-backend.md), [data-map.md](data-map.md).

## 1. Accounts and apps

- [ ] **Two Shopify apps for `<brand>`, one read and one write.** Create both in the Dev Dashboard, in the brand's
      own merchant organization (not ours). The read app asks only for read scopes:
      `read_orders`, `read_products`, `read_inventory`, `read_locations` and `read_returns`. The write app needs
      `write_orders`, `write_draft_orders` and `write_inventory`. Install each on the brand's store. The write app is
      created now but stays unused until a later phase turns writes on.
      - **Add `read_all_orders` to both apps.** It lets the read app read orders older than 60 days, and the write app
        change them. An app in the brand's own organization
        [needs no approval for it](https://shopify.dev/docs/api/usage/access-scopes#orders-permissions). Without it on
        an app, everything that app does works on the last 60 days.
      - **Other optional scopes the hub accepts.** Read app: `read_customers`, `read_discounts`, `read_reports` and
        `read_shopify_payments_disputes`. Write app: `read_customers`, `read_products`, `write_products`,
        `write_merchant_managed_fulfillment_orders`, `write_third_party_fulfillment_orders`, `write_returns` and
        `write_discounts` (or a `write_` scope's own `read_`). A store without one keeps everything else.
      - **Add no other scope.** The hub refuses a grant that holds one it doesn't know, which stops that app's
        connection until the scope is removed. Give a store a new scope only once a hub that accepts it is live there,
        and don't roll that hub back past it.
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
- [ ] **The app for Inhouse in Slack** (Plugins > Connectors > Slack), only if the brand wants to ask Inhouse in Slack. It's a second app
      beside the one above, in the brand's workspace, made from a manifest: api.slack.com/apps, Create New App, From a
      manifest.
      1. Bot scopes: `app_mentions:read`, `channels:history`, `channels:join`, `channels:read`, `chat:write`,
         `files:read`, `files:write`, `im:history`, `users:read`. Nothing for private channels, group messages or email.
      2. Redirect URL: the brand host plus `/api/slack/link/callback`. Bot events `app_mention`, `message.channels` and
         `message.im`, sent to the brand host plus `/api/webhooks/slack/events`; interactivity on, sent to
         `/api/webhooks/slack/actions`. Messages tab on and not read-only. No socket mode and no token rotation.
      3. Install it to the workspace. By secret card, the signing secret goes on the brand Worker (`SLACK_SIGNING_SECRET`),
         the client secret and bot token on its hub (`SLACK_CLIENT_SECRET`, `SLACK_BOT_TOKEN`). The client ID and
         workspace ID are the hub's plain vars (`SLACK_CLIENT_ID`, `SLACK_TEAM_ID`).
      4. Add the two exemptions in section 2, then press Retry on the app's Event Subscriptions page: it reads Verified.
      5. An Admin turns it on in Plugins > Connectors > Slack and picks its channels, and each person links their own account there.
- [ ] **Payload logging off on the brand's Anthropic key.** Create the key in the brand's own workspace, turn payload
      logging off, and check the setting reads off before the key goes on the Worker.

## 2. Cloudflare Access: one sign-in application

One host, one sign-in application (plus the path-specific Bypass apps for Shopify's and Slack's requests, the OAuth client file and the diagram frame script `/diagram-frame.js`), one sign-in (decision [0032](decisions/0032-one-door-two-roles.md)). The brand's
people and our own people all sign in there. Ours are ordinary Admins, so their emails are in this application's
policy and each has an Admin invite. There is no second sign-in application and no second host.

- [ ] **Brand app**: `<brand host>`, policy allows the brand's people and the Inhouse people who need access, with
      the brand's identity provider.
- [ ] **Shopify webhook exemption.** Add a path-specific Access application on the brand host for
      `/api/webhooks/shopify/*` with a Bypass policy that includes Everyone. Shopify can then reach the Worker's
      HMAC verification without signing in.
      [Cloudflare Access bypass for public endpoints](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/#bypass-a-public-endpoint)
- [ ] **OAuth client file exemption.** The same, for the exact path `/oauth/client.json`, never a wildcard. A tool's
      sign-in server reads this file to learn who is asking, and it can't sign in to Access.
- [ ] **Slack exemptions**, only with the app for Inhouse in Slack. The same, one application for each exact path:
      `/api/webhooks/slack/events` and `/api/webhooks/slack/actions`, never a wildcard. The Worker checks Slack's signature
      and the request's age itself. Add them only once a release with Inhouse in Slack is live there, and remove them
      before going back to one without it.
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
- [ ] **Making images.** `t:images` is on unless an Admin turns it off in Settings; at most 200 pictures a day (an Admin can set 100 or 50 there, the default model, each model's switch and the quality), bounded by the brand's monthly cap. Every picture and cut-out is made through OpenRouter: store an OpenRouter key with credits as a provider key on the brand's AI Gateway (provider `openrouter`, alias `default`), next to the Anthropic one. Without it, or with no credits left, each call says image making isn't set up. Muse Image 2.0 doesn't go through the gateway (OpenRouter refuses it there): it needs the brand account's Zero Trust organisation with the Gateway proxy on (Zero Trust, Settings, Network, Firewall, Proxy; leave TLS decryption off, so Gateway never reads the request or its key), and a second OpenRouter key, with a low limit of its own, set on the product Worker as the secret `OPENROUTER_MUSE_KEY` (`wrangler secret put`, by card). Without the key, Muse is refused with "isn't set up on this account", nothing is charged, and the other models work. Two things come before the brand's first deploy, whether or not it will use Muse, since every product deploy carries the binding: the brand's deploy token has the account permission "Connectivity Directory: Admin" (Cloudflare asks it of a token that deploys a Worker with a `vpc_networks` binding), and the Zero Trust organisation exists (a deploy on an account without one hasn't been tried).
- [ ] **Every model's `tm:<id>:on` is `off`** unless that model passed the read-side eval set (decision 2). Turn on
      only the models that passed, one at a time, and record the eval run id beside each.
- [ ] Every action on Shopify's Permissions and Slack's Where Inhouse posts stays off until the brand asks for it, so the agent can't change anything in a tool, and notices reach the bell. The one exception: once an Admin confirms a write tool on a tool connected by address, the agent proposes writes there and each call waits for its own OK.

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
