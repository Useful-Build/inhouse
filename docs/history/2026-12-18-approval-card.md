# Handoff: the approval card (final, locked Dec 18)

> **Status (2026-12-19):** Approved by Wasim on 2026-12-18. Being built as the milestone fleet `fleet/approval-card`: the tracking issue and the run order are in [KICKOFF.md](2026-12-18-approval-card/KICKOFF.md).

This is the one source for the new approval card: the Sentence card with Ink answers. It replaces today's card everywhere an approval is drawn. Everything here is final. If a board and this file ever disagree, this file wins; say so in the PR.

Written against `main` at f1a0ed820. If `ask-card.ts`, `AskCard.tsx` or `card-fold.ts` moved since, re-read them first.

## 0. Where everything is

Everything below lives in the repo, in the folder `docs/history/2026-12-18-approval-card/` next to this file. It stands on its own: no canvas access is needed.

- **`reference/previews/{view}-{theme}.html`:** one standalone page per board (5 views × dark and light). They open offline in any browser, straight from disk: no server, no build. Only the Geist web font comes from Google Fonts; offline, the system font stands in and every size, colour and motion is still right. Start here to see the design and play its motion.
- **`reference/boards/ApprovalFinal.dc.html`:** the whole component (markup, CSS, logic), as the design canvas holds it. Read it as plain HTML and JS. The `Approve4-*.dc.html` wrappers only show which props each board passes (`theme`, `view`); they need the canvas runtime (`support.js`, `/_blob/...`) and don't open on their own. Use the previews to see them.
- **`reference/source/`:** the same component in parts. `data.js` is `ask-card.ts` ported line for line, plus the design helpers and the sample cards. `logic.js` is the press flow and `view()`, which turns one card into what the markup draws. `card.css` holds every number and timing. `card.html` is the card's markup. `frame.html` is the page around the cards (the chat stage, the steps row, the page sections); it's scaffolding, not part of the build. The theme variables and the `--spring` curve are only at the top of the board file's style.
- **The canvas** (Claude Design, "Today page card layouts", page "Approval card · final (Dec 18)") is Wasim's private artifact; the boards titled "Approval card · final · …" there are the same as the files above. Everything else on that page and its Archive page is history.

| Board (dark and light) | Shows |
| --- | --- |
| In a chat, every step | Twelve steps, played or clicked: hover each answer, Tab, press Allow once (Approved, Going out now, Done, the fold), then No on a refund (strike, Not approved, fold) |
| Every kind, waiting | 12 cards: ask, nudged routine ask, exact, admins card for an admin, admins card for its asker (Withdraw), batch list, batch table, unreviewed custom tool, connected tool that says what it does, asks again (lapsed), a teammate's card, a refused answer |
| Every state, and the edges | 14 cards: sending, sent, partly sent, failed, needs a check (single and batch), denied, withdrawn, expired, more arrived while you looked, couldn't refresh, no longer there, loading, couldn't load |
| On the Approvals page | Needs your approval (own card, an admin's view of Dana's card, a batch) and Waiting on your team (Priya's card, read only), with Open |
| In a routine run | The run report's Drafted approvals as compact rows, and an approval inside the report as the full card |

## 1. Why it looks like this

- **The ask is the headline.** The title is the largest thing on the card (22px). Tool and status sit above it in one quiet line. The state shows in words, not an icon tile.
- **One main answer.** It's a solid ink button with a small arrow. The other answers are quiet text buttons, and a soft tint follows the pointer between them. No sits inline with the rest. It's rarely pressed but it's the safe answer, so it's never hidden or pushed away.
- **Say what an answer does before it's pressed.** One caption under the answers explains the answer you're on. When Always allow is offered, the caption starts on what Always allow covers (the server's own line), so that's visible without hovering.
- **Honest progress.** Sending has no set length, so the line under the title creeps toward the end and never claims it's done. It completes only when the server says so.
- **No new server words.** Every kicker, outcome, label, count and refusal is the one `ask-card.ts` already produces. The client adds only the fixed captions in §5.

## 2. Scope: where the card goes

| Place | File | What changes |
| --- | --- | --- |
| A chat's ask part | `src/screens/chat/AskCard.tsx` (`AskPart`, `AskCard`) | The new card |
| The chat's stand-in while the card's code loads | `src/screens/chat/ask-part.tsx` (`ACTION_CARD`, `ACTION_CARD_LOADING`) | The same loading skeleton as the card (§7), so nothing changes shape when the card lands |
| Approvals, Needs your approval | `src/screens/approvals/AgentAsks.tsx` (`AskSections`, mine) | The new card, with Open and the asker's name (`whose`), as today |
| Approvals, Waiting on your team | same file (team) | The new card, read only (no answers), as today |
| An ask inside a routine run's report | via `AskPart` in the run chat | The new card |
| The run report's Drafted approvals | `src/screens/RoutineRun.tsx` (`DraftedApproval`, `STATUS`) | Compact row (§6). Its own `STATUS` map goes; it uses `kickerOf` |
| A card's side panel (Show N more) and a batch's full list (See all) | `src/screens/chat/CardSheet.tsx`, `BatchSheet.tsx` | Their answer row uses the same answers and caption (§4). The panels are not drawn on the boards; follow the card |
| The steps row a settled card folds into | `src/screens/chat/CardSteps.tsx`, `card-fold.ts` | **Unchanged.** The boards' fold row is a stand-in for today's row |
| Toasts after an answer | `answeredToast`, `batchApprovedToast`, the level toasts | **Unchanged** |
| Activity lines, the sidebar badge, the status line | | **Unchanged** |

Not approvals, so they keep their own look: agent questions (`QuestionCard`, the composer question), Connect cards (`ConnectBody`), file-delete cards (`LibraryDeleteBody`), team memory approvals, Today's finding cards, Settings › Auto-approvals.

Desktop and phone both get the card, since it's one component and already fluid (`max-w-full`). The phone projects are frozen (decision 0031), so check a phone width by eye in the CI screenshots and change no phone layout around it.

## 3. The card, top to bottom

Numbers are the board's (`card.css`). Colours are tokens (§8).

- **Shell:** keeps `w-prose-measure max-w-full` (520px) and `shadow-card`. Radius 20px. Padding 18px 22px 20px. Today's `ACTION_CARD` gets these values; `ACTION_CARD_LOADING` follows (§7).
- **Meta line** (`min-h` 18px, 12.5px, `muted-foreground`, gap 6px, one line):
  - **Logo**, a 16px box holding a 14px logo. Resolve it with `toolLogo(data, key)` from `step-data.ts`, the same way the Tools page and steps do. The key comes from `card.tool.accountId`: a built-in is the part before `:` (`shopify:northline-outdoor` → `shopify`), a connection is `mcp:<slug>`. Add a unit test for both. If there's no logo, use the neutral tool glyph (the board draws a plug), never initials.
  - **Tool name:** `card.tool.label`, `foreground-2`, 500, 4px right margin. Always shown, including on admins cards (`subtitleOf` drops it there today).
  - **Kicker:** what `subtitleOf` says after the ` · `, drawn on its own with no dot. A waiting batch shows `coversLine`. A waiting table shows `tableTotal` joined with a comma ("12 changes, 2,400 stock units"), and the header no longer shows the separate `data-card-total`. Ellipsis on overflow. Colour by state (§7).
  - **Time:** `askedAt` as relative time ("now", "4 min ago", "3 h ago", then a date), 11.5px, tabular, pushed right. Use the app's own time formatter if one exists for this; otherwise add one in `lib/format`.
  - **Open:** only with `onOpenChat` and `chatId`, as today. 12.5px 500 `foreground-2`, a 14px chevron, 24px high, radius 7px, tint on hover, `aria-label` "Open the task: {title}".
- **Title:** `cardTitle(card)`, 22px, 600, `-0.024em`, line-height 1.25, `text-wrap: balance`, `wrap-anywhere`, 12px top margin. It keeps `tabIndex={-1}` and `headingRef`, because focus lands here after a press. **The title never changes**: outcomes go on their own line.
- **Hairline:** 1px `divider`, 12px under the title, with a fill layer for progress (§7).
- **Routine line** (`card.routineRun`): `fromRoutineWords`, unchanged; 13px `foreground-3`, the 15px repeat icon, 10px top; hover `foreground`. Opens the run, as today.
- **Says** (`card.says`): 14px, 1.55, `foreground-2`, 10px top.
- **Unreviewed note** (`unreviewedText`): 13px, 1.5, `foreground-3`, 10px top.
- **Rows** (8px top). The same rows as today, in the same order and logic (`SingleRows`, `singleTake`, `CARD_ROWS` = 2, `ItemRowView` for a batch), drawn as one list:
  - Each row is flex with a 12px gap, 8px vertical padding, a `divider` line under it (none on the last), 13.5px `foreground-2`.
  - The reference (order number, item id) is mono 12px `muted-foreground`, min width 48px.
  - Main text grows; an optional sub line is 12px `muted-foreground`.
  - The amount is right-aligned, tabular, `foreground-2`.
  - A table adds a head row (11.5px 500 `muted-foreground`, padding 4px 0 6px) with the amount head right-aligned. Keep it a real `<table>` with `<th scope="col">` for screen readers, styled to match.
  - A custom tool's inputs show a label column (112px, 12.5px `muted-foreground`) from `shortLabels`. `ArgValue` stays as is: a long value folds at six lines behind Show all, and is never cut.
- **More line** (2px top, 13px `muted-foreground`): "and N more", then the link ("Show N more", "Show more" with "{n} inputs", or "See all {n}"), the same words and conditions as today. The link is 13px 500 `foreground-2`, underlined in `border-strong` with a 3px offset, and the underline turns `currentColor` on hover.
- **Joiner note and `detail.note`:** as today, styled like the unreviewed note.
- **Risk line:** `riskLine`, read as a sentence (§5), 12.5px 500 `warning-text`, 10px top. It's hidden for a batch and for unreviewed cards, as today.
- **Lapse** (waiting with `lapsed`): 13px, 1.5, `warning-text`, 10px top.
- **Outcome** (§7): 14px 500 `foreground`, 12px top.
- **More arrived** (`leftOver`): "{moreArrivedText} They're in Approvals.", 13px `foreground-3`, 8px top.
- **Answers**, the caption and the refusal (§4).

## 4. The answers

One component, `CardAnswers`, used by `AskCard`, `CardSheet` and `BatchSheet`. It takes the buttons (`buttonsOf`), the covers line (`alwaysCoversOf`), held/busy, the pressed key, `pressStart` and the press handler.

- **Row:** wraps, 4px gap (6px between rows), 16px above.
- **Order:** exactly `buttonsOf`. When Always allow is nudged it comes first and is the main answer; otherwise Allow once is. No is always last except Withdraw.
- **Main answer** (`primary`): `bg-primary`, `text-primary-foreground`, 600, 36px high, 0 16px padding, radius 10px. Shadow `0 1px 2px rgb(0 0 0 / .12), inset 0 1px 0 rgb(255 255 255 / .12)`. It ends with a 14px arrow: a chevron (6.5px, 1.6px stroke) with a stem (11px by 1.6px) that grows in when you're on it.
- **Other answers:** transparent, `foreground-2` 500 14px, 36px high, 0 14px padding, radius 10px. On hover or focus they turn `foreground` and a tint (`--answer-tint`, §8) fills the button.
- **A quiet first answer** (the needs-a-check pair, or any row whose first answer isn't the main one) moves 14px left so its text lines up with the card's text.
- **The tint moves like one highlight.** When you move from one answer to the next, the old tint shrinks toward where you went (clip-path, 200ms ease-in) and the new one grows from where you came (320ms ease-out, 70ms later). Leaving an answer only counts after 60ms, so moving across goes straight over. Direction comes from button order (`onWord` / `offWord` and the `or` class in `logic.js`). The main answer has no tint; it turns `--primary-hover` instead.
- **Focus:** the app's own `:focus-visible` outline (`ui-base.css`: 2px `--ring` at a 2px offset). The board now draws exactly that. Don't draw a separate ring. Keyboard focus moves the tint and caption the same way hover does.
- **Press:** scale .97.
- **Caption** (10px above, 12.5px, 1.5, `muted-foreground`, `text-wrap: pretty`, min height 20px): one sentence for the answer you're on (§5).
  - With nothing hovered it explains Always allow when that's offered (the covers line), otherwise the main answer.
  - Changing sentences: the old one fades out first (100ms, 3px blur, 2px down), then the new one fades in 60ms later (200ms). They never overlap.
  - Always allow's covers line starts with `{alwaysLabel} covers ` in 600 `foreground-3`. It's the Always allow button's `aria-describedby`, as today.
- **Held** (`busy || unread`): answers are drawn but take no press. Once pressed (`busy`): the pressed answer at .6 opacity, the others at .3. Not yet read (`unread`): all at .5, no tint, the caption stays on its default.
- **After a press that guesses** (answer or level): see the outcome line in §7. The pressed answer stays drawn (arrow out) while the card is approved or sending, and only on the card where it was pressed. Keep the pressed key and `buttonsOf(shown)` in state for that. A card read cold as approved or sending shows no answers.
- **Kept answers never press again.** Every kept answer is `disabled` whenever the card's state is neither `waiting` nor `needs_check`, not only while `held`. `busy` clears as soon as the server replies, while the card is often still sending, and `pointer-events: none` (the board's) doesn't stop the keyboard.
- **Refusal** (`refusalOf` words, and the level's `levelChangedText` / `levelFailedText`), under the answers: 13px, 1.5, `destructive-text` (as today, and the same in both panels), 10px top, `role="alert"`. It sits **outside** the part that folds away, and shows in every phase: the level's refusals arrive only after the use settled, and a conflict can bring back a card that was already answered.
- **Couldn't refresh** (`failed !== null` with a card): the failure takes the answers' place, never the card. 16px top; the words in `destructive` 13px; Try again is an outline button 32px high, `border-strong`. The answers and the caption give way to it, as on the board.
- **Check each change** (a batch needing a check): the main answer, caption "Opens every change, to say for each whether it went out.", opens the full list as today.
- **In the panels** (`CardSheet`, `BatchSheet`): the same answers and caption, at the panel's foot. The main answer stops stretching (`flex-1` goes). `CardSheet` takes the card's own buttons, as today. `BatchSheet` keeps its own rules exactly:
  - `buttonsOf(opened).filter(b => b.kind === 'answer')`, shown only while the card waits (`BatchSheet.tsx:133`);
  - it sends with the opened card (`AskCard.tsx` `onAnswer: b => send(b, sheet)`), so "Approve all N" never names more items than the answer covers, and Withdraw never shows there;
  - its captions come from that same opened card.

  Its per-item It went out / It didn't go out stay small outline buttons.

## 5. Words

**The server's words are unchanged.** `kickerOf`, `outcomeOf`, `buttonsOf`, `coversLine`, `alwaysLabel`, `refusalOf`, `moreArrivedText` and the toasts keep their text and their tests.

Client changes, all in `ask-card.ts` with unit tests:

1. **Meta line:** a new `metaOf(card, whose)` returns `{ tool, kicker, warn }`. It's `subtitleOf` split in two, with the tool always present and a table's waiting kicker `tableTotal(b).replace(' · ', ', ')`. Replace `subtitleOf`'s use in the card. `CardSheet` and `BatchSheet` may keep `subtitleOf` for their headers.
2. **`riskLine` reads as a sentence:** "Moves money, reaches customers, can't be taken back." (same facts, same order; each fact after the first lowercased; a full stop at the end). The port is in `reference/source/data.js`.
3. **Captions** (`captionOf(card, button)`): new fixed words.

| Answer (`key`) | Caption |
| --- | --- |
| `always`, with `alwaysCovers` | **{alwaysLabel} covers** {alwaysCovers} |
| `always`, without | Your Inhouse agent won't ask next time. |
| `once` | Just this one. It asks again next time. |
| `approve`, single | It goes out now, exactly as shown. |
| `approve`, batch | Sends the {itemsText} on this card. Any that arrive later wait for their own approval. |
| `level` | Approves this use and sets {levelTool.name} to Always allow. |
| `deny` | Nothing goes out. |
| `withdraw` | Takes your request back. Nothing goes out. |
| `sent` (It went out) | Marks it as sent. |
| `failed` (It didn't go out) | Marks it as not sent. |
| Check each change | Opens every change, to say for each whether it went out. |

4. **Kicker colour by state** (§7). A sent batch with `failedCount` reads amber ("Partly done" isn't a success).
5. **Gone** (not a change; today's `GONE_KICKER` and `GONE_TEXT` in `AskCard.tsx`, kept there): the kicker "No longer there" and the line "This isn't there any more." in place of the outcome.

## 6. The run report's compact rows (`DraftedApproval`)

- One row per drafted approval, in a plain list: 12px vertical padding, `divider` lines between, no box around each.
- Left: the tool's 16px logo, top-aligned, 3px down.
- Middle: the title (14.5px 600, `-0.01em`), then a line (12.5px `muted-foreground`) with the tool name (`foreground-2` 500) and `kickerOf(card, whose)` in the card's kicker colour. `whose` is `whoseCard(card, meId, nameOf)`, as `AgentAsks.tsx:73` builds it. The run is readable by the whole team, so a teammate reads "Waiting for Dana Kim", never "Needs your approval" on someone else's card.
- Right: "Open in Approvals ›", in the card's Open style.
- `RoutineRun.tsx`'s `STATUS` map and its chips go, so the run says "Going out now", "Didn't go out", "Not approved" and "Taken back", exactly like the card.
- The section head and its note ("Nothing is sent until someone approves") stay. The board's run header and chip are scaffolding: the report's header doesn't change.

## 7. States and motion

Phases: **waiting** (`waiting`), **going** (`approved`, `sending`), **done** (everything else). Nothing is ever swapped for a new element; every change is a transition on elements that stay.

| State | Kicker (colour) | Under the title | Answers | Chat |
| --- | --- | --- | --- | --- |
| waiting | `metaOf` (muted) | Lapse line if `lapsed` | `buttonsOf` | Stays |
| approved | Approved (muted) | Line creeps; "It's going out now." / "They're going out now." | The pressed one stays, if pressed here | Stays |
| sending | Going out now (muted) | same | same | Stays |
| sent | Done (`app-success`); Partly done (`warning-text`) | `outcomeOf` word by word; line completes and fades | Fold away | Folds; a partly sent batch stays (`staysOf`) |
| failed | Didn't go out (`destructive`) | `result` | Fold away | Stays |
| needs_check | Needs a check (`warning-text`, 500) | `result` | It went out / It didn't go out, or Check each change; they stay | Stays |
| undone | Taken back (muted) | Strike; "You took it back. Nothing went out." | Fold away | Folds |
| denied | Not approved (muted) | Strike; "You said no. Nothing went out." | Fold away | Folds |
| withdrawn | Withdrawn (muted), title `foreground-3` | `lapsed` or the default | Fold away | Folds |
| expired | Expired (muted), title `foreground-3` | `lapsed` or "No one answered in 7 days. Nothing went out." | Fold away | Stays |

Which states fold in chat doesn't change (`card-fold.ts` `STAYS`, `staysOf`).

Motion (`card.css` has every value):

| What | How |
| --- | --- |
| Kicker change | The old words roll up and out, the new roll up from below: transform 420ms `--spring`, opacity 200ms, colour 300ms |
| Line while going | Fill (`brand`) grows from the left to 85% over 8s on `cubic-bezier(.1,.7,.2,1)`. It slows and never finishes by itself |
| Line on done | Grows to 100% in 240ms ease-out (`app-success` when sent), then fades over 400ms after a 500ms hold |
| Outcome words | Each word rises 6px out of a 4px blur, 340ms ease-out, 22ms apart, starting 80ms in. The going line ("It's going out now.") gives way to the final one: its words lift 6px and fade as the new words arrive in the same spot |
| Strike (No, taken back) | A 2px line draws left to right through every line of the title, 560ms `--ease-in-out-strong`; the title turns `muted-foreground` |
| Rows after the outcome | Rows, more, risk, says, the unreviewed note and the routine line dim to .6 (300ms) |
| Answers on done | Height to 0 (grid rows 1fr → 0fr, 500ms `--ease-drawer`) and fade (240ms). Not for needs_check |
| Caption while going | Collapses (height and margin, 400ms `--ease-drawer`); the outcome line says what's happening |
| Arrow | Stem scales in from the left and the head moves 3px, 200ms ease-out, on hover and while pressed |
| Main answer hover | `--primary-hover`, 180ms |
| Press | Scale .97, 160ms ease-out |

**Reduced motion:** every transition is near instant (1ms, no delays) and the skeleton doesn't pulse. The words carry every state.

**Edge states:**

- **Loading** (no card yet): three skeleton bars (34%, 72% at 20px high, 52%; `fill`; a 1.4s pulse) and "Loading the action." in 13px `muted-foreground`. The card keeps today's `min-h-80` (about 320px, a usual card's height), with the words at the top.
- **Couldn't load** (first read failed): `refusalOf` words in 13.5px `destructive` and an outline Try again, at the top of the same 320px card.
- **Gone** (a read answered not found): it overrides the phase, as today.
  - No answers, and no going or final outcome: "This isn't there any more." takes the outcome's place.
  - The progress line stops and hides, and its settle reads stop.
  - The title turns `foreground-3`.
  - The says line, risk line, Show more and See all are hidden.
- **Couldn't refresh, refused, held:** §4.
- **More arrived:** `leftOver` line, shown once the card left waiting (as today).

## 8. Tokens

Use tokens, never the hex values. Board variables map like this:

| Board | Token |
| --- | --- |
| `--card`, `--fg`, `--fg2`, `--fg3`, `--mfg` | `card`, `foreground`, `foreground-2`, `foreground-3`, `muted-foreground` |
| `--div`, `--bd2`, `--fill` | `divider`, `border-strong`, `fill` |
| `--pri`, `--prifg`, `--brand` | `primary`, `primary-foreground`, `brand` |
| `--good`, `--amber`, `--bad` | `app-success`, `warning-text`, `destructive` (the refusal line: `destructive-text`) |
| `--e-out` | `--ease-out` |

New tokens (light / dark). `ui-base.css` is base-owned and never edited (`DESIGN.md` §3), so each one is an app token: named `--app-*`, set in both `:root` and `.dark` in `src/index.css`, mapped in `@theme inline` and registered in `src/lib/merge-config.ts` (`DESIGN.md` §4). This file and the boards call them by their short names below; in the code they're `--app-primary-hover`, `--app-answer-tint`, `--app-ease-drawer`, `--app-ease-in-out-strong` and `--app-spring`:

| Token | Light | Dark | For |
| --- | --- | --- | --- |
| `--primary-hover` | #2e2e33 | #ffffff | The main answer on hover, focus and press |
| `--answer-tint` | rgb(0 0 0 / .045) | rgb(255 255 255 / .065) | The quiet answers' highlight, Open's hover |
| `--ease-drawer` | cubic-bezier(.32, .72, 0, 1) | same | Folds and collapses |
| `--ease-in-out-strong` | cubic-bezier(.77, 0, .175, 1) | same | The strike |
| `--spring` | the `--spring` `linear()` at the top of `reference/boards/ApprovalFinal.dc.html`'s style | same | The kicker roll |

The board's dark `--bad` (#ee8f7d) and dark `--bd2` (.14) are the canvas's approximations: the tokens win.

## 9. Accessibility

- The card is `role="group"` labelled by its title, as today. The title takes focus after a press, as today.
- Answers are real buttons. `aria-label` rules stay as today (the level and withdraw/resolve labels name the tool or title). The caption is visual help: only the covers line is wired with `aria-describedby`.
- The outcome line is `aria-live="polite"`; refusal and couldn't-refresh are `role="alert"`; loading is `role="status"`.
- Animated words must still read as a sentence: render the words as inline spans with their spaces, inside one `<p>`.
- Contrast: `muted-foreground` on `card` is the floor for every line; the a11y project must pass.
- Hover is never the only way to see something: the caption follows focus, and the covers line shows by default.

## 10. Findings left open (file each as a `backlog` issue; not part of this build)

1. **Approvals can show nothing at all.** If someone's only cards are their own, with nothing they can press (waiting on someone else, no Withdraw), `AskSections` hides Needs your approval (`ok` is 0, `AgentAsks.tsx:96`). But `Approvals.tsx:48` counts `mine.length`, so the empty state doesn't show either, and the page is blank under its header.
2. **A run's approval may show twice** in the run report: once as an ask part in the run's chat and once in Drafted approvals. Check whether both show for one card, and decide which stays.
3. **Stale docs:**
   - `docs/features/approvals.md` names old section titles.
   - `chats.md`'s gap "a batch whose state is sent but some of whose items failed folds like any sent card" is out of date: `staysOf` keeps it.
   - `moreArrivedText`'s doc comment still says "their own OK"; the code says "approval".

## 11. Tests and docs to update

- **Unit:** `ask-card.test.ts` and `ask-card.property.test.ts`:
  - `metaOf` for every state, `whose` and kind;
  - `riskLine`'s sentence;
  - `captionOf` for every button `buttonsOf` can return (property: every button has a non-empty caption);
  - the logo key from `accountId`.

  Also `AskCard.test.ts`, `AskCard.instant.test.ts`, `.revisit` and `.switch`: the pressed answer stays only when pressed here and stays disabled; the unread look; a refusal stays visible after the answers fold; gone hides the outcome and progress. Then `RoutineRun.test.ts` (kicker words, `whose` for a teammate's card), `agent-asks.test.ts` and `routine-link.test.ts`.
- **E2E (CI):**
  - Specs that read `data-card-subtitle`, `data-card-total`, `data-card-always` or `data-card-risk` need the new selectors or text: `real/actions-ui`, `real/batch-ui`, `real/members-approve-ui`, and the frozen phone specs `any-tool-cards-ui-phone` and `asking-demo-phone` (only under `PHONE=1`).
  - Specs that drive the card through its kept selectors should pass unchanged; run them to prove it: `real/actions-flow`, `real/admin-card-ui`, `real/m3-flow`, `card-revisit`, `chat-fold`, `bell-follows-answers`, `question-composer`, `today-approvals`, `visual`.
  - **Keep every selector tests use today:**
    - `data-action-card`, `data-action-id`;
    - `data-card-actions` (with `="failed"`; `AskCard.revisit.test.ts` also imports `CARD_ACTIONS_ROW`, so keep that export or update the test);
    - `data-card-rows`, `-detail`, `-more`, `-says`, `-unreviewed`, `-routine`, `-args`, `-joiners`, `-detail-note`;
    - `data-arg`, `data-arg-label`, `data-arg-value`, `data-arg-folded`, `data-arg-show-all`, `data-args-show-all`;
    - `data-left-over`, `data-run-approval`.
  - Replace `data-card-subtitle` with `data-card-meta` (the line) and `data-card-kicker` (its words), and `data-card-always` with `data-card-caption`. Add `data-card-outcome`. `data-card-total` goes (the total is in the kicker) and `data-card-risk` stays.
- **Visual baselines** change (chat, Approvals, run report). Update them through `baselines.yml`.
- **Feature map:** `docs/features/approvals.md` (the approval card entries, and Drafted approvals on the run) and `docs/features/chats.md` (the ask card in a chat): `Expected`, `Covered`, `Gaps`.
- **Demo:** `app/src/agent/sample-data/actions.json` already holds most of the boards' cards. Make sure the demo shows a waiting card of each kind and the done, failed, needs-a-check and denied states. Invented data only.

## 12. Done means

- [ ] One card in chat, on Approvals (both sections), in a run report and in the panels' answer rows. The compact rows in Drafted approvals use the card's kicker words.
- [ ] Meta line with logo, tool, kicker and time, and no icon tile. The 22px title never changes after an answer.
- [ ] Ink main answer with its arrow; quiet answers with the moving tint; No inline. The caption follows hover and focus, and shows Always allow's covers by default.
- [ ] Press: approved at once (No: denied), the pressed answer held, the line creeping, the kicker rolling, the outcome word by word, the answers folding away. Withdraw and the check answers wait for the server, held at .6/.3.
- [ ] All 10 states and the edges (loading, couldn't load, couldn't refresh, refused, gone, unread, more arrived, partly sent) match the boards in dark and light, and fold or stay in chat as `card-fold.ts` says.
- [ ] Every value comes from the boards' source, every colour is a token (§8), and reduced motion is instant.
- [ ] Unit tests for `metaOf`, `riskLine`, `captionOf` and the logo key. Light checks pass locally; CI runs E2E, a11y and visual; live QA films an approval in a chat (Allow once, then No), on Approvals and in a run report.
