# Team Settings > "What the agent can do": three mockups

Files: `a.html` (grouped list, inline edit), `b.html` (compact table, save bar), `c.html` (summary rows, side sheet). Each is self-contained (tokens copied from `app/src/index.css` and `app/src/ui-base.css`, light theme, built for 1440px inside the Settings shell). Sources and the build script are in `src/` (`python3 -I src/build.py` rebuilds). Fonts fall back to the system font because Geist is self-hosted in the app and these files load no external assets.

Sample data: Northline Outdoor (the demo brand), Shopify store in USD, Slack connected. Values are the server defaults (`server/packs/ecommerce-shopify/operations/*.ts`, `server/outbox/operations/slack-channel-post.ts`) with Remove stock switched off so an off row shows.

## What's wrong with today's page

1. **Walls of text per row.** Each row stacks five blocks: title, a "Shopify · On" meta line, the `pageLine` paragraph, a bulleted list of limit sentences and an approval sentence (`app/src/screens/settings/Ceiling.tsx:53-61`). Eight rows come to about 40 lines of grey prose.
2. **On/off is a word, not a control.** State is the text "On" or "Off" inside the grey meta line (`Ceiling.tsx:55`). An off row looks the same as an on row at a glance.
3. **Limits are sentences, two controls packed into one.** `limitLines` (`ceiling-words.ts:178-185`) reads "Up to 200 orders a day through Always allow, across the team" and "More than 5 at once needs an exact OK, and up to 500 in one batch" (bulk threshold and batch size in one sentence). The window's labels are the same sentences: "Most orders a day through Always allow, across the team", "Exact OK when more than this at once" (`ceiling-words.ts:271-275`). Jargon: "exact OK", "in one go".
4. **Robotic approval line.** `approvalLine` (`ceiling-words.ts:197-202`): "An admin approves it exactly, every time, because it moves money and it reaches a customer." It repeats on every row, even where it says nothing new ("The person who asked approves it first, or chooses Always allow.").
5. **No grouping by tool.** Rows sort by `order` (`shared/packs/installed.ts:334`, slack post is order 2), so Slack sits between "Add tags to orders" and "Remove tags from orders". The tool name only appears in the grey meta line.
6. **Confusing names.** Page and menu label "What the agent can do" is a sentence (`settings/menu.ts:31`), and the only section heading "Actions in your tools" just restates it (`Ceiling.tsx:46`). The connected-tools row is "Use a write tool" by "A connected tool" (`installed.ts:335`), a tool name that names nothing.
7. **Admins can't act.** Admins get a read-only list and "The Inhouse team sets these." (`Ceiling.tsx:43`); the only edit path is a per-row "Change" button that opens a modal (`Ceiling.tsx:62`, `113-144`). The refusal copy is "Only the Inhouse team can change this." (`ceiling-words.ts:309`), and the member note mentions the Inhouse team too (`Ceiling.tsx:38`).
8. **A second, unrelated control tacked on below.** "Changes in connected tools" with a two-sentence description (`settings/content.ts:446-450`, `t:mcp_writes`) sits under the actions as its own section.
9. **Kill-switch copy leaks into the UI.** "Changes are switched off in this build. This is what is set now." (`Ceiling.tsx:43`, `ceiling-words.ts:308`).
10. **The lowering consequence is hidden.** "Lowering a limit or switching this off ends every Always allow for it" appears only inside the window, after typing (`Ceiling.tsx:135-137`), and turning an action off has no confirmation.
11. **Edge copy is technical.** With no store currency the money limit reads "in the smallest unit of the shop's currency" (`ceiling-words.ts:174`, `247`).

Not on this page but in scope of the same cleanup: "Plan allows" (the Inhouse ceiling over the monthly cap) on the Spending page (`settings/SpendBar.tsx:32`, `content.ts:58-81`).

## The three directions

**A. Grouped list with inline limits** (`a.html`)
- Idea: one card per tool. Each row is the action's name, one quiet line of limits ("200 orders a day · 100 per request · asks above 5 · 500 per batch") and a switch. "Edit" opens the fields in place, with a help line under each, the fixed approval fact and Save.
- Strengths: every limit readable at a glance with no clicks. The switch saves at once like every other Settings toggle, and turning off asks first. Editing keeps you on the page and in context.
- Trade-offs: the limits line gets long for the four batch actions (still one line at 800px). Two save models side by side: the switch is instant, limits use Save.

**B. Compact table** (`b.html`)
- Idea: one table with a column per limit (Daily limit, Per request, Ask above, Batch, On), grouped by tool. Select a number to edit it in place; changes collect in a floating save bar ("3 changes · Discard · Save changes").
- Strengths: densest and fastest to scan or compare across actions. One save for many edits, with the lowering warning in one place.
- Trade-offs: reads like a spreadsheet to a non-technical admin. Column meanings live in header tooltips, and limits that don't apply show as dots (8 of 28 cells). The approval fact squeezes into a pill beside the name and wraps on Refund orders.

**C. Summary rows with a side sheet** (`c.html`)
- Idea: each row is the name, a two-part summary ("200 orders a day · 100 per request"), On or Off and a chevron. The row opens a 440px side sheet (the Activity panel pattern) with the switch, each limit with its help line, an Approval card and Save.
- Strengths: the calmest page. It has room for help text and facts (approver, Always allow, why, last changed), and it scales to many more actions and packs.
- Trade-offs: "Ask above" and "Batch" are hidden until you open a row, and every change costs a click plus a sheet. The sheet covers the right side of the list while it's open.

## Proposed names

- Menu label and page title: **Actions** (under the Agent group, icon `tune`). One line under the title: "What your Inhouse agent may change in Shopify and Slack, and how much."
- Groups: the tool's own name with its logo and a count: "Shopify · 5 of 6 on", "Slack · 1 of 1 on".
- Action names stay the server's titles (`installed.ts`, pack data): Add tags to orders, Remove tags from orders, Create draft orders, Add stock, Remove stock, Refund orders, Post messages to a channel.
- Switch: no visible label in A and B (aria-label is the action's title); in C, "Your Inhouse agent can do this".
- Limits:
  - **Daily limit** (`perDayMax`): "Most a day under Always allow, for the whole team."
  - **Per request** (`unitsMax`): "Most in one request, however it's approved." On Refund orders it's **Largest refund**: "Any refund over this is refused."
  - **Always ask above** (`bulkThreshold`; "Ask above" as the table header): "More than this at once always asks first, even with Always allow."
  - **Batch size** (`batchMax`): "Most items one approval can hold."
- Fixed facts (not controls): "Asks every time" (Remove stock), "Admin approves each one" (Refund orders). Long form: "The person who asked approves it, or picks Always allow." / "The person who asked approves every one." / "An admin approves every refund."
- Lowering note: "Lowering a limit ends every Always allow for this action."
- Turn-off confirm (A): title "Turn off “Remove tags from orders”?", body "Your Inhouse agent stops doing this and nothing waiting for an OK goes out. Every Always allow for it ends."
- Footer: "Connected tools are set on each tool's page. Open Tools".

## Recommendation

**A.** It fixes every complaint with the least machinery: limits read at a glance, on/off is a real switch, and detail (help lines, approval fact) only shows when you edit. It matches how the rest of Settings saves toggles. Take C's Approval facts and "Last changed" into A's open editor if Wasim wants them. Move to C if packs grow past about 15 actions.

This is a designer's pick, not a judged one. By the evals rule, design options get a clean-arm Opus high judge on screenshots plus Wasim's own verdict. That didn't run here because this brief ruled out browsers and agents.

## Server controls each mockup shows

Server truth: `shared/contract/ceiling.ts` `CeilingValuesSchema` (enabled, perDayMax, unitsMax, bulkThreshold, batchMax), written by `server/permissions/ceiling.ts` `setCeilingStmt`. Which values apply comes from the row's `applies` (`shared/packs/ecommerce-shopify/pack.ts`, `installed.ts` `limits`). Bounds: limits 1 to 1,000,000,000 (money in minor units, so $0.01 to $10,000,000), bulk threshold 1 to 5, batch 1 to 500.

| Action | On/off | Daily limit | Per request | Always ask above | Batch size |
|---|---|---|---|---|---|
| Add tags to orders | yes | yes | yes | yes | yes |
| Remove tags from orders | yes | yes | yes | yes | yes |
| Create draft orders | yes | yes | yes | yes | yes |
| Add stock | yes | yes | yes | yes | yes |
| Remove stock | yes | no (exact only) | yes | no | no |
| Refund orders | yes | no (exact only) | yes (money, USD) | no | no |
| Post messages to a channel | yes | yes | yes | no | no |

All three mockups show exactly this set: 7 switches and 20 limit fields (A: 20 fields across the inline editors; B: 20 editable cells plus 8 "doesn't apply" dots; C: 20 fields across the sheets). Same validation in all three (whole numbers in bounds, money to 2 decimals, commas only between thousands), the same lowering warning and the same fixed approval facts.

Shown as facts, never as controls (the server fixes them per action): who approves (`approverKind`, from `memberMay`) and whether Always allow is offered (an effect flag in `guardrails` means exact every time).

Deliberately absent:
- **Members can approve**: it exists only for `mcp.tool.call` (`server/permissions/members-approve.ts:47`, `MEMBERS_APPROVE_OPERATION`), so it leaves with the connected-tools row. No built-in action has it.
- **Daily limit on Remove stock and Refund orders**: the row stores `perDayMax` but `applies.perDay` is false. No grant can cover an exact-only action, so `uses.ts` never reads it.
- **Bulk and batch on the three non-batch actions**: stored, `applies.batch` false.
- Connected tools row (`mcp.tool.call`), the "Changes in connected tools" switch (`t:mcp_writes`), any read-only state, "ask to raise it" and the Inhouse team.

## Notes for the refactor (not designed, just found)

- Route 151 (`server/api/ceiling.ts:30`) lets only the Inhouse team write today. Admin editing needs the matrix row and this check changed.
- `perDayMax` really is team-wide: all grants on one action share the one daily number (`server/permissions/uses.ts:5-7`, `81`), so "for the whole team" is accurate. One-off approvals don't count against it.
- A row with no ceiling row yet is off with the suggested values (`ceiling-store.ts` `rowOf`). "Last changed" in C would need an empty state for those ("Not changed yet").
- Checked: all three files ran in jsdom with no script errors. The checks cover row counts, fields per action, refusing out-of-bounds values, the lowering note, turn-off confirm, save and discard, and no en or em dashes or banned words. No visual check: the brief ruled out browsers.
