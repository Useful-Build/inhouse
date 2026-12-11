# Inhouse Settings wording draft

Drafted for the post-refactor end state: two roles (`Admin` and `Member`), no Inhouse team role or team requests, admins edit every team setting and removed/new rows are reflected throughout. Support email is shown as `<support email>` to be filled with the configured address.

---

## 1. Standardised terms

| Concept | Standard word | Replaces / notes |
|---|---|---|
| The AI assistant | **Inhouse agent** (or **your Inhouse agent** in sentences) | Bare "the agent", "your agent", vague "it" |
| Actions allowed without asking | **Auto-approvals** (page/list) / **auto-approval** (singular) | "Always allowed", "Done without asking", "Standing permission" |
| Manual confirmation before acting | **approval** / **approve** / **approval each time** | "OK", "your OK", "exact OK", "approves it exactly" |
| Workspace administrator | **Admin** (role label) / **an admin** (in sentences) | Mixed "Admin" / "admin" mid-sentence; removes "Inhouse team" |
| Non-admin workspace user | **Member** (role label) / **a member** (in sentences) | "person", "people" on Members and retention rows |
| Escalating a team setting as a Member | **Ask an admin** | "Ask the Inhouse team", "set by your Inhouse team" |
| External product support | **Inhouse support** (plain text + `<support email>`) | "Inhouse team", "your Inhouse team", "Ask the team" button |
| Tool write switches and caps | **Actions and limits** / **limits** | "What the agent can do", "ceiling" (jargon dropped) |
| Spend bounds | **Spending limits** (`Monthly spending limit`, `Per-job limit`) | Mixed "Spending cap", "Monthly cap", "Spending ceiling", "Job budget" |
| MCP connections | **custom tools** | "MCP", "tools connected by address", "A connected tool", "write tool" |
| Single-request vs multi-item limits | **per action** and **per batch** | "in one go", "at a time", "calls" |
| Model reasoning intensity | **Thinking effort** | "How hard it thinks" |
| Slack channel messaging | **Slack notifications** (`messages` for general posts, `alerts` for urgent updates) | "Slack notices", "notices", "Agent posts", "For now" |
| Immutable workspace change log | **Audit log** | Kept after weighing alternatives: "Change history" collides with `Activity > Changes`, "Workspace log" sounds like technical logs and "Audit log" is standard business vocabulary (Shopify, Xero, Slack) that explains why entries can't be edited or shortened |

---

## 2. Settings menu

Every page name also appears standalone in the command palette and as the page heading, so each name stands clearly on its own.

| Type | Current | Proposed | Reason |
|---|---|---|---|
| Group (personal) | You | **You** | |
| Page (`you-general`) | General | **General** | |
| Page (`you-memory`) | Memory | **Memory** | |
| Page (`you-permissions`) | Always allowed | **Auto-approvals** | More professional, pairs with main `Approvals` nav and unifies "Standing permission" |
| Group (team) | Agent | **Agent** | |
| Page (`team-agent`) | Inhouse agent | **Inhouse agent** | |
| Page (`team-modes`) | Models | **Models** | |
| Page (`team-memory`) | Team memory | **Team memory** | |
| Page (`team-ceiling`) | What the agent can do | **Actions and limits** | Shorter, clearer and drops vague 5-word phrasing while naming both switches and limits |
| Group (team) | Spending | **Spending** | |
| Page (`team-spend`) | Spending cap | **Spending limits** | Covers monthly limit, per-job limit, alerts, currency and billing accounts under one term |
| Group (team) | Team | **Team** | |
| Page (`team-members`) | Members | **Members** | |
| Page (`team-slack`) | Slack notices | **Slack notifications** | More natural than "notices" and matches `Notifications` in the top bar |
| Group (team) | Workspace | **Workspace** | |
| Page (`team-data`) | Data and access | **Data and privacy** | Support grants and 2FA are removed, so this page is about storage, retention, export and deletion |
| Page (`team-audit`) | Audit log | **Audit log** | |

### Shared Settings chrome (`Settings.tsx`)

| Element | Current | Proposed | Status |
|---|---|---|---|
| Search box placeholder | Search settings | Search settings | same |
| Search empty state | No settings match "{query}". | No settings match "{query}". | same |
| Team group lock tooltip / aria-label | Admins change these | Only admins can change these. Ask an admin. | changed |
| Narrow/phone read-only note | Change these on a computer. | Open Inhouse on a computer to change these settings. | changed |

---

## 3. Page-by-page copy

### General (`you-general`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section | Profile | Profile | same |
| Row | **Photo** *(no description; buttons: Upload, Remove)* | **Photo** *(no description; buttons: Upload, Remove)* | same |
| Row | **Name**<br>Shown to your team and in approvals. | **Name**<br>Shown to your team and in approvals. | same |
| Row | **Email**<br>Used to sign in. | **Email**<br>Used to sign in. | same |
| Row | **Role**<br>Admins can change team settings. *(values: Admin, Member, Inhouse team)* | **Role**<br>Admins can change team settings. *(values: Admin, Member only)* | changed |
| Section | Appearance | Appearance | same |
| Row | **Theme**<br>Light or dark. System follows your device. | **Theme**<br>System matches your device setting. | changed |
| Row *(demo-only)* | **Language**<br>Inhouse shows menus and messages in this language. | **Language**<br>Used for menus and messages across Inhouse. | changed |
| Row *(demo-only)* | **Text size**<br>The size of text and controls. | **Text size**<br>Scales text and controls across the app. | changed |
| Section | Region | Region | same |
| Row | **Time zone**<br>Your team's time zone. | **Time zone**<br>Used across your team for schedules, dates and times. | changed |

---

### Memory (`you-memory`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section | What your Inhouse agent knows about you | **What your Inhouse agent remembers about you** | changed |
| Dynamic rows | *{memory text}*<br>*{source}* *(button: Forget)* | *{memory text}*<br>*{source}* *(button: Forget)* | same |
| Toast (on Forget) | Forgotten. Your Inhouse agent will no longer use this. | Forgotten. Your Inhouse agent won't use this any more. | changed |
| Section | Privacy | Privacy | same |
| Row | **Only you can see this**<br>Teammates and admins cannot read your personal memory. *(value: Private)* | **Only you can see this**<br>Teammates and admins can't read your personal memory. *(value: Private)* | changed |
| Row | **Learn from my chats**<br>Your Inhouse agent saves your preferences as you work. Turn off to stop. | **Learn from my chats**<br>Save your preferences from chats automatically. | changed |

---

### Auto-approvals (`you-permissions`, formerly `Always allowed`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Page title | Always allowed | **Auto-approvals** | changed |
| Section | Done without asking | **Allowed without asking** | changed |
| Empty state | Nothing yet. When you choose Always allow on an action, it shows here. | No auto-approvals yet. When you choose Always allow on an action, it appears here. | changed |
| Loading / error | Loading what your Inhouse agent may do. / Couldn't load what your Inhouse agent may do. | Loading auto-approvals. / Couldn't load auto-approvals. | changed |
| Dynamic rows (`permissionDesc`) | **{title}**<br>{tool} · {scope} · Up to {n} a day, {m} at a time, within the team's daily limit [· Only in the routine "{name}"] [· For the whole team / For {teammate}] *(button: Remove)* | **{title}**<br>{tool} · {scope} · Up to {n} a day, {m} per action (within the team's daily limit) [· Only in "{name}" routine] [· Whole team / {teammate}] *(button: Remove)* | changed |
| Remove confirm dialog | **Stop allowing this?**<br>{title}. Your Inhouse agent will ask before it does this again. *(action: Remove)* | **Remove this auto-approval?**<br>{title}. Your Inhouse agent will ask for approval before doing this again. *(action: Remove)* | changed |
| Toast (on Remove) | Removed. Your Inhouse agent will ask first from now on. | Auto-approval removed. Your Inhouse agent will ask before doing this again. | changed |

---

### Inhouse agent (`team-agent`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section | About | About | same |
| Row | **Brand name**<br>Shown in the sidebar and in requests to your Inhouse team. | **Brand name**<br>Shown in the sidebar. | changed |
| Row (`t:tone`) | **Tone**<br>How it writes to suppliers, customers and your team. | *(removed)* | removed |
| Row (`t:signs`) | **Signs emails as**<br>Used on supplier and customer emails. | *(removed)* | removed |
| Section | Answers | Answers | same |
| Row (`t:max_turns`) | **Most steps in one answer**<br>An answer that needs more steps than this stops and says so. | **Max steps per answer**<br>Stops an answer if it takes more than this many steps. | changed |
| Section | *(web switches previously under Answers)* | **Web access** | new |
| Row (`t:websearch`) | **Search the web**<br>Let your Inhouse agent search the web. | **Search the web**<br>Allow your Inhouse agent to search the public web for answers. | changed |
| Row (`t:webfetch_on`) | **Read web pages**<br>Let your Inhouse agent open pages on the websites below. Off blocks them all. *(or: open any public website)* | **Read web pages**<br>Allow your Inhouse agent to open and read web pages. | changed |
| Row (`t:webfetch_mode`) | *(not on page; previously technical-only)* | **Which websites it can read**<br>Choose whether your Inhouse agent can open any public website or only the ones listed below. *(options: `Only the listed websites`, `Any public website`)* | new |
| Section (`WebsiteList.tsx`) | Websites it may read | **Allowed websites** | changed |
| List note (list mode) | It reads pages only on these. For anything else it tells you it can't and asks an admin to add the website. | Your Inhouse agent only opens pages on these websites. For any other site, it stops so you can ask an admin to add it. | changed |
| List note (open mode) | Set by the Inhouse team: any public website, so this list isn't used. | Set to any public website, so this list isn't used. | changed |
| List empty state | No websites yet, so it can't read any page. | No websites listed yet. Add a website below to let your Inhouse agent read it. *(Member read-only: No websites listed yet. Ask an admin to add websites.)* | changed |
| Input & button | Placeholder: `Paste a link, or type a name like example.com`<br>Button: `Add website` | Placeholder: `Paste a link or type a website, like example.com`<br>Button: `Add website` | changed |
| Section | What your Inhouse agent knows | **Memory and skills** | changed |
| Row | **Team memory**<br>Supplier, customer and stock rules the whole team shares. {n} things remembered. *(button: Open memory)* | **Team memory**<br>Shared rules for suppliers, customers and stock. {n} saved. *(button: Open team memory)* | changed |
| Row | **Skills**<br>The jobs it knows how to do. {n} skills, added by your Inhouse team. *(button: View skills)* | **Skills**<br>Saved workflows your Inhouse agent knows how to run. {n} available. *(button: Open skills)* | changed |

---

### Models (`team-modes`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section 1 | *(no heading)* | *(no heading)* | same |
| Column caption | How hard it thinks | **Thinking effort** | changed |
| Effort options (`EFFORTS`) | Low, Medium, High, Extra high, Highest | Low, Medium, High, Extra high, Highest | same |
| Row (`fable`, `models.json`) | **Max**<br>Fable 5.2 · Hardest problems and long jobs · costs most | **Max**<br>Fable 5.2 · Complex problems and long jobs · Highest cost | changed |
| Row (`opus`, `models.json`) | **Smart**<br>Opus 5.5 · Best for most work | **Smart**<br>Opus 5.5 · Best for everyday work | changed |
| Row (`sonnet`, `models.json`) | **Fast**<br>Sonnet 5.5 · Quick answers, still thinks well · half the cost | **Fast**<br>Sonnet 5.5 · Quick, reliable answers · Lower cost | changed |
| Row (`haiku`, `models.json`) | **Instant**<br>Haiku 5.5 · Simple lookups and sorting · costs least | **Instant**<br>Haiku 5.5 · Simple lookups and sorting · Lowest cost | changed |
| Default model suffix | · stays on as the default | · Default model | changed |
| Default switch tooltip | This is the default model. Pick another default to turn it off. | Choose another default model before turning this one off. | changed |
| Read-only text (`read-text.ts`) | team can use it / turned off | On / Off | changed |
| Section 2 | *(no heading)* | *(no heading)* | same |
| Row (`g:mode`) | **Default model** *(no description)* | **Default model**<br>Used for new chats unless someone picks another model. | changed |

---

### Team memory (`team-memory`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section (conditional) | Waiting for your OK | **Pending approval** | changed |
| Error row | **Couldn't load what waits for your OK.** *(button: Retry)* | **Couldn't load pending rules.** *(button: Retry)* | changed |
| Pending row buttons | Approve / Reject | Approve / Reject | same |
| Reject confirm dialog | **Reject this rule?**<br>Your Inhouse agent won't use it. *(action: Reject)* | **Reject this rule?**<br>Your Inhouse agent won't use it. *(action: Reject)* | same |
| Dynamic category sections | Suppliers, Customers, Stock and money *(demo `memory.json`: two items say "Set up by your Inhouse team")* | Suppliers, Customers, Stock and money *(update demo source strings to "Added during setup")* | changed |
| Section | How your Inhouse agent learns | **How team rules are saved** | changed |
| Row (`m:ask`) | **Ask before saving a team rule**<br>On: all new and changed team rules wait for an admin's OK. Off: rules from an admin's chat count at once; rules from other chats and from routines still wait. | **Require approval for all team rules**<br>When on, every new or updated rule waits for an admin to approve it. When off, rules from an admin's chat save right away; rules from members and routines still wait for approval. | changed |
| Row | **Teach it something**<br>Tell it a rule in a chat, in your own words. It shows here, after an admin's OK if Ask is on. *(button: Teach in a chat)* | **Add a team rule**<br>Describe a rule in a chat in your own words. It appears here once saved or approved by an admin. *(button: Add in chat)* | changed |

---

### Actions and limits (`team-ceiling`, formerly `What the agent can do`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Page title | What the agent can do | **Actions and limits** | changed |
| Member access note | Only admins and the Inhouse team can see this. | Only admins can view and change action limits. Ask an admin. | changed |
| Admin read-only note | The Inhouse team sets these. | *(removed; admins edit directly)* | removed |
| Loading / error | Loading what your Inhouse agent can do. / Couldn't load what your Inhouse agent can do. | Loading actions and limits. / Couldn't load actions and limits. | changed |
| Section 1 | Actions in your tools | **Tool actions** | changed |
| Op: `shopify.order.tag_add` | **Add tags to orders** (`Shopify`)<br>Adds 1 to 5 tags to orders in the connected store. | **Add tags to orders** (`Shopify`)<br>Add 1 to 5 tags to orders in Shopify. | changed |
| Op: `slack.channel.post` | **Post messages to a channel** (`Slack`)<br>Posts a message to a Slack channel the brand listed for notices. Links are removed and mentions stay silent. | **Post messages to Slack** (`Slack`)<br>Post a message to a listed Slack channel. Links are removed and mentions don't trigger notifications. | changed |
| Op: `shopify.order.tag_remove` | **Remove tags from orders** (`Shopify`)<br>Removes 1 to 5 tags from orders in the connected store. | **Remove tags from orders** (`Shopify`)<br>Remove 1 to 5 tags from orders in Shopify. | changed |
| Op: `shopify.draft_order.create` | **Create draft orders** (`Shopify`)<br>Creates a draft order with products, quantities, a note and tags. It has no customer and is never sent or completed. | **Create draft orders** (`Shopify`)<br>Create a draft order in Shopify with products, quantities, a note and tags. Drafts aren't sent or completed. | changed |
| Op: `shopify.inventory.restock` | **Add stock** (`Shopify`)<br>Raises the available stock of one product at one location in the connected store. | **Add stock** (`Shopify`)<br>Increase available stock for one product at one location in Shopify. | changed |
| Op: `shopify.inventory.reduce` | **Remove stock** (`Shopify`)<br>Lowers the available stock of one product at one location in the connected store. It can't be undone. | **Remove stock** (`Shopify`)<br>Reduce available stock for one product at one location in Shopify. Can't be undone. | changed |
| Op: `shopify.refund.create` | **Refund orders** (`Shopify`)<br>Refunds line items, and shipping if asked, on one order in the shop's currency. Shopify may send the customer its own refund notice. | **Refund orders** (`Shopify`)<br>Refund items and shipping on a Shopify order in your store currency. Shopify may email the customer a refund notice. | changed |
| Op: `mcp.tool.call` | **Use a write tool** (`A connected tool`) | (row removed: Wasim 12-06, per-tool read/write/off on each tool's page is the only switch) | removed |
| Row button | Change | **Edit limits** | changed |
| Limit lines (`ceiling-words.ts`) | Off. Your Inhouse agent can't do this.<br>Up to {amount} a day through Always allow, across the team<br>Up to {amount} in one go<br>More than {n} at once needs an exact OK, and up to {n} in one batch | Off. Your Inhouse agent can't do this.<br>Up to {amount} a day with auto-approval, across the team<br>Up to {amount} per action<br>More than {n} at once needs approval each time, up to {n} per batch | changed |
| Approval lines (`ceiling-words.ts`) | {who} approves it exactly, every time, because {why}.<br>{who} first, or chooses Always allow. | {who} must approve this every time because {why}.<br>{who} approves it first or turns on auto-approval. | changed |
| Edit modal (`Ceiling.tsx`) | Switch: `Let your Inhouse agent do this`<br>Fields: `Most {units} a day through Always allow, across the team`, `Most {units} in one go`, `Exact OK when more than this at once`, `Most in one batch`<br>Note: `Lowering a limit or switching this off ends every Always allow for it. People are asked again.`<br>Refusal: `Only the Inhouse team can change this.` | Switch: `Allow this action`<br>Fields: `Daily auto-approval limit ({units}, whole team)`, `Max {units} per action`, `Require approval above this count`, `Max per batch`<br>Note: `Lowering a limit or turning this off removes existing auto-approvals for this action. People will be asked again.`<br>Refusal: `Only admins can change action limits.` | changed |
| Section 2 | Connected tools | *(removed)* | removed |
| Row (`t:mcp_writes`) | **Changes in connected tools**<br>Your Inhouse agent may ask to make changes in tools connected by address. Off: it can still read them, and nothing waiting is sent. | *(removed)* | removed |

---

### Spending limits (`team-spend`, formerly `Spending cap`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Page title | Spending cap | **Spending limits** | changed |
| Section 1 (`SpendBar.tsx`) | This month so far *(card labels: `{spent} spent in {month}`, `Your cap`, `Plan allows`)* | **This month** *(card labels: `{spent} spent in {month}`, `Monthly limit`; `Plan allows` removed)* | changed |
| Spend ceiling (`s:cap_ceiling`) | `Your plan allows up to {ceiling} a month.` / `Plan allows` / `Ask to raise it` | *(removed)* | removed |
| Section 2 | This month | **Limits and currency** | changed |
| Row (`s:cap`) | **Monthly cap**<br>Chats, routines and jobs pause when the cap is reached. *(+ ceiling text)* | **Monthly spending limit**<br>Chats, routines and jobs pause once this limit is reached. | changed |
| Row (`s:job_cap`) | **Job budget**<br>A long job stops once it has spent this. It can go a little over. Up to $100. | **Per-job limit**<br>Stops a background job once it reaches this amount (may run slightly over). Up to $100. | changed |
| Row (`s:alert`) | **Alert at**<br>Admins get an email. | **Spending alert**<br>Emails admins when monthly spend reaches this percentage of your limit. | changed |
| Row (`s:currency`) | **Show amounts in**<br>The currency used for amounts in reports and emails. | **Display currency**<br>Currency shown for amounts in reports and emails. | changed |
| Section 3 | Pause | Pause | same |
| Row | **Pause Inhouse agent**<br>Stops every chat, routine and job at once. *(button: Pause Inhouse agent / Resume Inhouse agent)* | **Pause Inhouse agent**<br>Stops every chat, routine and job at once. *(button: Pause Inhouse agent / Resume Inhouse agent)* | same |
| Section 4 | Accounts | **Billing accounts** | changed |
| Row | **AI**<br>Your Anthropic account, billed at cost. *(value: Anthropic)* | **AI provider**<br>Billed at cost to your Anthropic account. *(value: Anthropic)* | changed |
| Row | **Hosting**<br>Your Cloudflare account, billed at cost. *(value: Cloudflare)* | **Hosting**<br>Billed at cost to your Cloudflare account. *(value: Cloudflare)* | changed |

---

### Members (`team-members`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section | {n} person / {n} people | **{n} member / {n} members** | changed |
| Dynamic member rows | **{name}**<br>{email} · {title} *(select: Admin, Member; tag: Invited; button: Remove)* | **{name}**<br>{email} · {title} *(select: Admin, Member; tag: Invited; button: Remove)* | same |
| Remove admin confirm | **Remove your admin role?** / **Remove {first}'s admin role?**<br>You won't be able to change team settings any more. Another admin has to give it back. *(action: Remove admin)* | **Remove your admin role?** / **Remove {first}'s admin role?**<br>You won't be able to change team settings any more. Another admin will need to give it back. *(action: Remove admin)* | changed |
| Remove member confirm | **Remove {name}?**<br>{first} loses access to Inhouse. The audit log keeps what {first} did. *(action: Remove)* | **Remove {name}?**<br>{first} will lose access to Inhouse. Their past actions stay in the audit log. *(action: Remove)* | changed |
| Row | **Invite someone**<br>They sign in with their work email. *(button: Invite)* | **Invite a member**<br>New members sign in with their work email. *(button: Invite member)* | changed |
| Invite dialog (`InviteDialog.tsx`) | **Invite someone**<br>They sign in with their work email. *(fields: Name, Work email, Title, Role; button: Invite)* | **Invite a member**<br>New members sign in with their work email. *(fields: Name, Work email, Job title, Role; button: Send invite)* | changed |

---

### Slack notifications (`team-slack`, formerly `Slack notices`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Page title | Slack notices | **Slack notifications** | changed |
| Section 1 | Channels | Channels | same |
| Empty / loading / error | No channels yet. Your Inhouse agent posts only to channels listed here.<br>Loading the channels.<br>**Couldn't load the channels** / Check your connection and try again. | No channels added yet. Your Inhouse agent can only post to channels listed here.<br>Loading channels.<br>**Couldn't load channels** / Check your connection and try again. | changed |
| Channel row (regular) | **#{name}**<br>Your Inhouse agent can post notices here. *(button: Remove)* | **#{name}**<br>Your Inhouse agent can post messages here. *(button: Remove)* | changed |
| Channel row (alerts, auto-approval on) | **#{name}**<br>The alerts channel. Standing permission: the agent posts here without asking, up to {n} posts a day. Approvals, questions and problems post here too. | **#{name}**<br>Alerts channel. Auto-approval is on: your Inhouse agent can post here without asking, up to {n} messages a day. Approvals, questions and issues also post here. | changed |
| Channel row (alerts, posting off) | **#{name}**<br>The alerts channel. Approvals, questions and problems post here. No standing permission: once posting is switched on, marking it lets the agent post here without asking. | **#{name}**<br>Alerts channel. Approvals, questions and issues post here. Auto-approval isn't active until Slack posting is turned on. | changed |
| Channel row (alerts, no auto-approval) | **#{name}**<br>The alerts channel. Approvals, questions and problems post here. No standing permission: the agent asks before it posts here. | **#{name}**<br>Alerts channel. Approvals, questions and issues post here. Your Inhouse agent asks before posting other messages. | changed |
| Remove channel confirm | **Remove #{name}?**<br>Your Inhouse agent stops posting there. Notices already posted stay in Slack. *(action: Remove)* | **Remove #{name}?**<br>Your Inhouse agent will stop posting here. Existing messages stay in Slack. *(action: Remove)* | changed |
| Row (alerts channel auto-approval) | **Standing permission**<br>Admin: To stop the agent posting to #{name} without asking, remove it in Always allowed. *(button: Open Always allowed)*<br>Member: An admin can remove the agent's standing permission to post to #{name}. | **Auto-approval**<br>Admin: Your Inhouse agent can post to #{name} without asking. Remove this in Auto-approvals. *(button: Open auto-approvals)*<br>Member: Your Inhouse agent can post to #{name} without asking. Ask an admin to remove it. | changed |
| Section 2 (controls, admins) | *(no heading)* | *(no heading)* | same |
| Row | **Add a channel**<br>Public channels in your Slack. *(or: Channels shared with another company, and ones the connected Slack account isn't in, can't be added.)* *(select: Choose a channel / None to add)* | **Add a channel**<br>Only public channels your connected Slack account belongs to can be added. Channels shared with external companies aren't supported. *(select: Choose a channel / No channels available)* | changed |
| Row | **Alerts channel**<br>Marking this channel lets the agent post here without asking, up to {n} posts a day. Approvals, questions and problems post here too. *(confirm: Mark #{name} for alerts? / Mark for alerts; Inhouse team branch removed)* | **Alerts channel**<br>Where approvals, questions and issues are posted. Picking a channel also turns on auto-approval for up to {n} messages a day there. *(confirm: Set #{name} as your alerts channel? / Set alerts channel)* | changed |
| Section 3 | How notices work | **How Slack notifications work** | changed |
| Row (posting on) | **Agent posts**<br>Your Inhouse agent asks before it posts to a listed channel, unless it has a standing permission there. Inhouse's own alerts, like a failed routine, post to your alerts channel. | **Agent messages**<br>Your Inhouse agent asks before posting to a listed channel unless auto-approval is on. System alerts, like a failed routine, go straight to your alerts channel. | changed |
| Row (posting off) | **For now**<br>The agent's notices reach the bell in the app. Inhouse's own alerts, like a failed routine, post to your alerts channel. | **In-app notifications**<br>Your Inhouse agent's updates appear under the bell in Inhouse. System alerts, like a failed routine, still post to your alerts channel. | changed |
| Row | **While Slack is paused**<br>Alerts pause while Slack is paused or needs a reconnect. | **When Slack is paused**<br>Notifications pause if Slack is paused or disconnected. | changed |
| Row | **Who can read them**<br>Anyone in a listed channel can read these alerts, guests included. | **Channel visibility**<br>Anyone in a listed channel, including Slack guests, can see messages posted there. | changed |

---

### Data and privacy (`team-data`, formerly `Data and access`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Page title | Data and access | **Data and privacy** | changed |
| Section 1 | Where your data stays | **Data storage** | changed |
| Row | **Your tools**<br>Orders, customers and money stay in your own tools. Your Inhouse agent reads what a job needs. *(value: Stays in each tool)* | **Connected tools**<br>Orders, customers and financial data stay in your own tools. Your Inhouse agent only reads what a task needs. *(value: In each tool)* | changed |
| Row | **Inhouse agent**<br>Chats, memory, routines and logs are stored on your own Cloudflare account. *(value: Your Cloudflare)* | **Workspace data**<br>Chats, memory, routines and logs are stored in your own Cloudflare account. *(value: Your Cloudflare account)* | changed |
| Row | **AI models**<br>Questions go to Anthropic through your own account. *(value: Your Anthropic)* | **AI processing**<br>Requests are sent to Anthropic through your own account. *(value: Your Anthropic account)* | changed |
| Section 2 | How long things are kept | **How long data is kept** | changed |
| Row (`d:chats`) | **Chats**<br>Older chats are deleted automatically. *(+ "The Inhouse team sets this.")* | **Chats**<br>Chats older than this are deleted automatically. | changed |
| Row (`d:steps`) | **Activity and steps**<br>Every step it took, kept for checking later. *(+ "The Inhouse team sets this.")* | **Activity history**<br>Records of actions and steps your Inhouse agent took. Older entries are deleted automatically. | changed |
| Row | **Next cleanup**<br>Anything older than these periods is deleted then. *(value: {nextCleanup})* | **Next cleanup**<br>Data older than your retention periods is deleted at this time. *(value: {nextCleanup})* | changed |
| Row | **Audit log**<br>Changes to settings, rules and people. Cannot be shortened. *(value: 12 months)* | **Audit log**<br>Record of changes to settings, rules and members. Always kept for 12 months. *(value: 12 months)* | changed |
| Section 3 | Who can get in | **Access** | changed |
| Row | **Your team**<br>People sign in with their work email. *(value: {n} members)* | **Team sign-in**<br>Members sign in with their work email. *(value: {n} members)* | changed |
| Row (`d:support`) | **Inhouse team access**<br>Your Inhouse team can sign in to fix and improve your Inhouse agent. Every visit is in the audit log. *(grant control / toggle)* | *(removed)* | removed |
| Row (`d:2fa`) | **Two-step sign-in**<br>Everyone confirms with a code when they sign in. | *(removed)* | removed |
| Section 4 | Take it with you | **Export and delete** | changed |
| Row | **Export everything**<br>Chats, files, memory, routines, skills, settings and logs in one file. It downloads as it is gathered, which can take a few minutes. *(button: Export)* | **Export workspace data**<br>Download your chats, files, memory, routines, skills, settings and logs in one file. Large exports can take a few minutes. *(button: Export data)* | changed |
| Error (`exportRefused`, too large) | Your brand has too much data for one download. Ask the Inhouse team to export it for you. | Your workspace has too much data for a single download. Email Inhouse support at `<support email>` to request an export. | changed |
| Error (`exportRefused`, grantRequired) | Support access has ended, so the export didn't start. Ask an admin to grant it again. | *(removed with support grant)* | removed |
| Row | **Delete Inhouse agent and its data**<br>Removes chats, memory and logs from your Cloudflare account. Your tools are not touched. *(button: Ask the team)* | **Delete Inhouse agent and its data**<br>Permanently removes chats, memory and logs from your Cloudflare account without changing your connected tools. Email Inhouse support at `<support email>` to request deletion. *(plain text value, no button: `Inhouse support · <support email>`)* | changed |

---

### Audit log (`team-audit`)

| Kind | Current | Proposed | Status |
|---|---|---|---|
| Section 1 | Today | Today | same |
| Section 2 | Earlier | Earlier | same |
| Empty / loading | Still loading. Changes show here in a moment.<br>Nothing changed yet. Changes to settings, rules and people show here. | Loading audit log.<br>No changes yet. Changes to settings, rules and members appear here. | changed |
| Pagination row | **Older changes**<br>Showing the most recent changes. *(button: Load more)* | **Older changes**<br>Showing the most recent changes. *(button: Load more)* | same |
| Section 3 | Keep a copy | **Export** | changed |
| Row | **Download the log**<br>Every change to settings, rules, people, tools and memory. Kept for 12 months. Nobody can edit it. *(button: Download CSV)* | **Download audit log**<br>Permanent 12-month record of changes to settings, rules, members, tools and memory. Entries can't be edited. *(button: Download CSV)* | changed |
| Demo entries (`audit-log.json`) | Entries authored by `Inhouse team` and `Alex Romero (Inhouse team)` ("signed in to fix a connection") | Replace with brand admin entries and remove support sign-in entries | changed |

---

### Removed unused keys (not currently rendered on any Settings page)

These keys exist in `shared/contract/settings-table.ts` and `shared/contract/settings.ts` and are removed in the refactor:

| Key | Current label in `settings.ts` | Status |
|---|---|---|
| `n:channel` | Send alerts to | removed |
| `n:slack` | Chat app alerts | removed |
| `n:weekly` | Weekly report | removed |

---

## 4. Consistency changes outside Settings (names only)

- **Sidebar group (`app/src/shell/Sidebar.tsx`)**: `Your agent` -> **`Inhouse agent`**; remove the `Your Inhouse team` icon button.
- **Account menu (`app/src/overlays/Menus.tsx`)**: remove `Your Inhouse team` entry and `Inhouse team` role badge.
- **Command palette (`app/src/overlays/CommandPalette.tsx`)**: remove `Message the team` and `Report a bug` actions; add legacy search keywords (`always allowed`, `ceiling`, `cap`, `budget`, `notices`, `access`) to `EXTRA`.
- **Approvals screen (`app/src/screens/Approvals.tsx`, `app/src/screens/approvals/AgentAsks.tsx`)**: `Needs your OK` -> **`Needs your approval`**; `your agent` -> **`your Inhouse agent`**.
- **Usage screen (`app/src/screens/Usage.tsx`, `app/src/state/derive.ts`)**: `Spending cap` -> **`Monthly spending limit`**; `Spending cap reached.` -> **`Spending limit reached.`**
- **Top bar banner (`app/src/shell/TopBar.tsx`)**: `Spending cap reached.` -> **`Spending limit reached.`**; `Raise the cap` -> **`Raise spending limit`**.
- **Chat action cards & notices (`app/src/screens/chat/ask-card.ts`, `turn-text.ts`, `unreviewed.ts`)**: `Settings, Always allowed` -> **`Settings > Auto-approvals`**; `ask the Inhouse team to raise the limit` -> **`ask an admin to raise the limit`**; `spending cap` -> **`spending limit`**; `Your Inhouse team hasn't reviewed this tool yet` -> **`Inhouse hasn't reviewed this custom tool yet`**. *(Optional paired decision: keep the card button `Always allow` or align it to `Auto-approve`.)*
- **Skills screen (`app/src/screens/Skills.tsx`)**: filter tab `By Inhouse team` -> **`Built-in`** (or **`By Inhouse`**).
- **Tools screen (`app/src/screens/Tools.tsx`, `app/src/screens/tools/page/view.ts`)**: `tools connected by address` -> **`custom tools`**; `Your agent` -> **`Your Inhouse agent`**; `Ask your Inhouse team` -> **`Ask an admin`**.
- **Audit log setting names (`app/shared/contract/settings.ts` `SETTING_LABELS`)**: update labels to match the new Settings row titles and drop the removed keys.
- **Help and guides (`app/src/agent/sample-data/help.json`)**: `monthly cap` -> **`monthly spending limit`**; remove `Your Inhouse team` references.
- **Inhouse team error screen (`app/src/shell/InhouseAccount.tsx`)**: remove `This is an Inhouse team account` screen once the `inhouse` role is gone.
