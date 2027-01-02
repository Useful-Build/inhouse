# Onboarding checklist for a new brand

Work top to bottom. Tick each item and keep the record in the private ops repo, never here. This repo is public: no
brand names, account ids, hostnames or emails in it. Placeholders below, such as `<brand>` and `<house host>`, are
filled from the ops repo.

Related: [runbook-backend.md](runbook-backend.md), [data-map.md](data-map.md).

**This list can't be finished today.** These steps aren't possible yet, and the text below or the runbook says so at each one.
All are planned for the "First brand" milestone, whose list is in the private ops repo:

- Deploying a brand: the only release workflow is pinned to the house (section 3).
- Letting Shopify's privacy webhooks through sign-in (section 2).
- Monitoring a brand (section 6).
- Restoring a brand: the drill is pinned to the house, and the switch to the restored database isn't automated
  ([#594](https://github.com/Useful-Build/inhouse/issues/594), and "Restore" in the runbook).
- Deleting one person's data: done by us on request, with a tool that isn't built yet
  ([#1289](https://github.com/Useful-Build/inhouse/issues/1289)).

Don't put a paying brand live before all five are done.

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
        `write_discounts` (the fulfillment, returns and discounts ones also as their `read_` scope). A store without
        one keeps everything else.
      - **Add no other scope.** The hub refuses a grant that holds one it doesn't know, which stops that app's
        connection until the scope is removed. Give a store a new scope only once a hub that accepts it is live there,
        and don't roll that hub back past it.
- [ ] **Protected customer data access, per app.** The scopes alone aren't enough: without this, Shopify connects and
      then refuses every order read. In the Dev Dashboard open the app, then Settings, Access requests, Protected
      customer data access, Manage. Pick the data, press Request access, and check the page shows it as granted, not as
      a draft. Shopify doesn't review it for a custom app.
      [Shopify protected customer data](https://shopify.dev/docs/apps/launch/protected-customer-data)
      - **Level 1** (customer data without the four fields below), both apps, always: orders need it.
      - **Level 2, name and email**, for customer details: on the read app for customer lookups, on the write app for the
        customer's name on an approval card.
      - **Level 2, all four fields** (name, email, address and phone) plus `read_reports`, on the read app, only if the
        brand wants Shopify's analytics, such as the conversion rate.
        [Shopify's rule for analytics](https://shopify.dev/docs/api/admin-graphql/latest/queries/shopifyqlQuery)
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
      4. Add the Access exemptions in section 2 before running `shopify app deploy` for each app. They aren't possible
         yet, so this step waits for them.
      5. Verify each topic's URL in the Dev Dashboard. A delivery with an invalid HMAC should return 401 and a
         correctly signed test delivery should return 2xx. See the backend runbook for handling requests.
         [Shopify privacy law compliance](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)
- [ ] **The Slack app.** Create it in the brand's workspace (or install ours, as the brand chooses). Note the signing
      secret and bot token for a secret card (the exact steps are to confirm in the rehearsal). Keep it to the channels the brand names.
      Its redirect URL list holds one address: the brand host plus `/api/connect/callback`. The hub's `CONNECT_REDIRECT_URI` is the same address (set by the ops repo's house config). An Admin connects Slack
      from the brand app (Plugins, Connectors, Slack, Connect) once the brand is live. Do the same at any provider where a client
      is registered by hand.
      **Turn on Slack's MCP server for the app** (api.slack.com/apps, the app, Agents, "Enable Slack MCP Server"). The
      hub reads Slack only through Slack's MCP server (`mcp.slack.com`), so with it off, sign-in works but every search
      and channel read fails (the hub logs `upstream_rejected`; house, 2026-12-07). Leave "Mark this app as an agent
      app" off. Turning the switch on adds about 27 user scopes to the app's settings and shows a "reinstall your app"
      banner: don't reinstall from the dashboard. The hub's sign-in asks only for its own scopes
      (`app/hub/connectors/mcp/manifests/slack.ts`), so the connected token stays at those, and the existing connection works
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
- [ ] **The model key.** It's stored on the brand's AI Gateway, never on the Worker: the Worker holds only the gateway's
      own token.
      1. Create the key in the brand's own Anthropic workspace, turn payload logging off, and check it reads off.
      2. Create the AI Gateway in the brand's Cloudflare account with authentication on and "Require provider
         credentials" on. With that second setting off and no stored key, calls can run on Cloudflare's billing instead
         of the brand's key, and nothing says so.
      3. In the gateway, Provider Keys, add the Anthropic key. Leave the alias as `default`.
         [Cloudflare: bring your own keys](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)
      4. After the test chat in section 6, check that its usage shows on this key in the Anthropic console.

## 2. Cloudflare Access: one sign-in application

One host, one sign-in application (plus the path-specific Bypass apps for Shopify's and Slack's requests, the OAuth client file and the diagram frame script `/diagram-frame.js`), one sign-in (decision [0032](decisions/0032-one-door-two-roles.md)). The brand's
people and our own people all sign in there. Ours are ordinary Admins, so their emails are in this application's
policy and each has an Admin invite. There is no second sign-in application and no second host.

- [ ] **Brand app**: `<brand host>`, with the brand's identity provider. The policy allows the brand's **email domain** or
      its identity provider group, never a list of single people, plus the Inhouse people who need access. With a list,
      an Admin can invite a colleague in the app and Cloudflare still stops them. An allowed person with no invite
      gets no further than Inhouse's own refusal.
- [ ] **Shopify webhook exemptions. Not possible yet:** the release check and the app accept only the open paths they
      know, and Shopify's aren't on either list. Once they are, add one path-specific Access application on the brand host
      for each exact path, never a wildcard, each with a Bypass policy that includes Everyone:
      `/api/webhooks/shopify/customers-data-request`, `/api/webhooks/shopify/customers-redact` and
      `/api/webhooks/shopify/shop-redact`. The Worker checks Shopify's signature (HMAC) itself. Then check that an unsigned
      POST to each gets the Worker's 401, not a sign-in page.
      [Cloudflare Access bypass for public endpoints](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/#bypass-a-public-endpoint)
- [ ] **OAuth client file exemption.** The same, for the exact path `/oauth/client.json`, never a wildcard. A tool's
      sign-in server reads this file to learn who is asking, and it can't sign in to Access.
- [ ] **Diagram frame exemption.** The same, for the exact path `/diagram-frame.js`, a static script.
- [ ] **Slack exemptions**, only with the app for Inhouse in Slack. The same, one application for each exact path:
      `/api/webhooks/slack/events` and `/api/webhooks/slack/actions`, never a wildcard. The Worker checks Slack's signature
      and the request's age itself. Add them only once a release with Inhouse in Slack is live there, and remove them
      before going back to one without it.
- [ ] Check it: a person in the policy with an invite signs in; one with no invite is refused (`not_invited`); one not
      in the policy never reaches the app.

## 3. Provision and deploy

**Not possible yet:** no workflow deploys a brand. The ops repo's `house-release.yml` is pinned to the house's names.
Don't deploy a brand by hand or from a laptop. This is what a brand needs, in order:

- [ ] **The account:** the brand's own Cloudflare account on Workers Paid, with the zone for the brand's host, a Zero Trust
      organisation, and a deploy token with the rights the ops repo lists.
- [ ] **Access service tokens:** one each for `smoke`, `monitor` and `release`, allowed by the brand's Access application.
- [ ] **Data:** the D1 database with every migration applied, and the R2 bucket.
- [ ] **Backup expiry on the bucket.** Nothing sets this for you: without it every nightly backup is kept forever, and the
      data map's 30 days isn't true. On a new bucket, run in `app/`:
      1. `node --input-type=module -e "import { lifecycleConfig } from './ops/coverage/chat-watch-connectors/r2-lifecycle.ts'; console.log(JSON.stringify(lifecycleConfig()))" > <file outside the repo>`
      2. `npx wrangler r2 bucket lifecycle set <bucket> --file <that file>`. It replaces every rule on the bucket.
      3. `npx wrangler r2 bucket lifecycle list <bucket>` and check that `backups/` and `restore/` expire after 30 days.

      On a bucket already in use this deletes every backup older than 30 days: get Wasim's OK first.
- [ ] **The runner image**, pushed to that account's registry.
- [ ] **The hub, before the product Worker.** By secret card before its first deploy: `HUB_TOKEN_KEYS` and
      `SHOPIFY_CLIENT_SECRET`. Plain vars: `SHOPIFY_SHOP`, `SHOPIFY_CLIENT_ID`, `CONNECT_REDIRECT_URI` and `APP_ORIGIN`.
      Together or not at all: the write app's `SHOPIFY_WRITE_SHOP`, `SHOPIFY_WRITE_CLIENT_ID` and secret
      `SHOPIFY_WRITE_CLIENT_SECRET`.
- [ ] **The product Worker.** Secrets, by card: `AUDIT_HASH_KEY`, `AI_GATEWAY_TOKEN` and `SHOPIFY_WEBHOOK_SECRETS`. Vars:
      `AI_GATEWAY_ID` and `INHOUSE_ACCESS` (the Access application and the three service tokens).
- [ ] **Dictation's speech model**, copied into the brand's bucket. Without it dictation can't be set up.

## 4. People

- [ ] **The first Admin.** Use the brand's own email, allowed by the Access policy. `app/server/seed/first-admin.ts` writes
      the invite as SQL for the brand's database. It's part of the deploy above, so it waits for the same workflow (the
      house release's own step invites our Admin, not a brand's). Sign in once as them and check that Settings loads.
- [ ] **Everyone else.** An Admin adds them in Settings, Members, "Invite someone". Inhouse sends no email: send them the
      brand's address yourself, and tell them to use their work email.
- [ ] **Our own people.** Anyone of ours who needs access gets an Admin invite from an Admin, and their email goes
      in the brand Access policy. Remove both when they leave.
- [ ] Record which Admin at the brand approves a restore, in writing. See Restore in the runbook.

## 5. Settings

An Admin sets these in Settings before anyone chats. A new brand starts with none of them set.

- [ ] **Monthly limit** (Settings, Spending). No limit set counts as $0, so the agent answers nothing until an Admin sets
      one. Check "Alert" and "Limit for one background job" on the same page.
- [ ] **Brand name and Time zone** (Settings, General). With no time zone set, routines, daily limits and dates run on New
      York time.
- [ ] **Websites Inhouse may open** (Settings, Web access). A new brand is on "Only websites you list" with an empty list,
      so the agent opens no website on its own, only a link someone pastes into a task. List the websites the brand names,
      or pick "Any public website" or "None".
- [ ] **Search the web** (Settings, Web access). **Off** for a new brand. Turn it on if the brand wants it. Each search
      costs $0.01 and counts toward the monthly limit.
- [ ] **Making images.** `t:images` is on unless an Admin turns it off in Settings; 500 pictures a day unless an Admin picks 200 or 1,000 there (an Admin also sets the default model, each model's switch and the quality), bounded by the brand's monthly cap. Every picture and cut-out is made through OpenRouter: store an OpenRouter key with credits as a provider key on the brand's AI Gateway (provider `openrouter`, alias `default`), next to the Anthropic one. Without it, or with no credits left, each call says image making isn't set up. Muse Image 2.0 doesn't go through the gateway (OpenRouter refuses it there): it needs the brand account's Zero Trust organisation with the Gateway proxy on (Zero Trust, Settings, Network, Firewall, Proxy; leave TLS decryption off, so Gateway never reads the request or its key), and a second OpenRouter key, with a low limit of its own, set on the product Worker as the secret `OPENROUTER_MUSE_KEY` (`wrangler secret put`, by card). Without the key, Muse is refused with "isn't set up on this account", nothing is charged, and the other models work. Two things come before the brand's first deploy, whether or not it will use Muse, since every product deploy carries the binding: the brand's deploy token has the account permission "Connectivity Directory: Admin" (Cloudflare asks it of a token that deploys a Worker with a `vpc_networks` binding), and the Zero Trust organisation exists (a deploy on an account without one hasn't been tried).
- [ ] **Models** (Settings, Models). A model nobody has set is **on**. Turn off every model that hasn't passed the read-side
      eval set, and record the eval run id beside each one you leave on.
- [ ] Every action on Shopify's Permissions and Slack's Where Inhouse posts stays off until the brand asks for it, so the agent can't change anything in a tool, and notices reach the bell. The one exception: once an Admin confirms a write tool on a tool connected by address, the agent proposes writes there and each call waits for its own OK.

## 6. Before the first real chat

- [ ] A test chat works as the first Admin and as a Member. Each sees only their own chats, and an Admin gets a refusal on a Member's chat.
- [ ] Ask for one recent order, and for last week's conversion rate if the brand wants analytics. A refusal here means the
      protected customer data access in section 1 is missing or still a draft.
- [ ] A second person, invited by the brand's Admin, signs in with no help from us.
- [ ] Monitoring reports the brand, and its alert reaches the on-call person. **Not possible yet:** the ops repo's health
      check asks the house only.
- [ ] Pause and resume both work (runbook, "Pause a brand").
- [ ] The first nightly backup ran (01:30 UTC): `/api/health` shows `backup_fresh` ok with the backup's age, not
      `no backup yet`.
- [ ] One restore rehearsal passed, with invented data on a spare deployment, never on the brand's. **Not possible yet**
      (runbook, "Restore").

The soak canary isn't an onboarding step. It runs on the house only (runbook, "The soak canary"): never plant one in a
brand's store.

## 7. If the brand moves to another shop

For example, from a development store to its live one. Follow "Point a brand at another shop" in the runbook. Without its
clearing step, Today mixes both shops' numbers for up to two weeks
([#2717](https://github.com/Useful-Build/inhouse/issues/2717)).

**Onboarding record.** Date: ___ Brand: ___ Who: ___ Result: ___ (kept in the ops repo)
