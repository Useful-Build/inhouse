# 0033. Connected tools: the Tools page switch is the approval

- Status: proposed, 2026-12-07 (Wasim's decisions of 2026-12-07; accepted when the plan PR is approved)
- Amended: 2026-12-10, items 3 and 9 (Wasim's decision on issue #1349: approval follows the tool, not its text); item 3
  again the same day (a tool a reviewed manifest names takes its connect start when it appears later)
- Supersedes in part: master plan D3 (`docs/history/2026-11-24-master-plan.md`, "a write tool on an MCP server whose
  effect Inhouse hasn't reviewed"), master plan sections 4.4 ("Unknown write tools always ask") and 12 ("writes ask"),
  [0032](0032-one-door-two-roles.md) item 6 (the exact OK for each connected write), the one-door plan section 2.6
  guard 3, [0025](0025-slack-is-a-connected-tool.md) (Slack read-only for the agent), the connect-any-tool plan's
  "unknown writes always ask" and S-40's "still exact, every time".
- Plan: [Open tools, a one-click catalog and the chat fixes](../history/2026-12-07-open-tools-and-chat-fixes.md)

## Context

Every write on a connected MCP tool asked for an OK, every time, and Always allow never covered it. Slack exposed a
fixed list of 8 reads and refused its writes. With a catalog of well-known tools, asking on every write means approving
the same thing twice: once when an Admin turns the tool on, and again on each call. Anthropic and OpenAI both default to
asking and let a person turn that off per tool; neither runs writes unattended by default.

## Decision

1. **Every tool a server offers can be used**, built-in or connected, subject to its switch.
2. **Three states for a write tool:** Off, Ask each time, On. On means the agent uses it with no per-call approval. A
   read tool is Off or On.
3. **Defaults on connect only:** reads On, writes Off; tools a catalog manifest classes `send` (outside the brand) start
   on Ask; `destructive` start Off with a warning. A tool the manifest doesn't know is Off. On a server with no
   manifest, only `readOnlyHint === true` makes a tool a read, and its reads are sent once. A tool that appears after
   connect starts on Ask each time, unless a reviewed manifest names it: then it takes the start it would have had on
   connect (the hub's connect starts, `hub/connections/defaults.ts`), so a sign-in again that asks more scopes brings
   their tools as a connect would. A tool that changes after connect (a new description or schema) keeps the mode an
   Admin set and is used with its new definition; a read whose read-only mark turns write becomes Ask each time. A tool
   an Admin confirmed as something other than a read keeps that class if the server later starts labelling it read-only,
   the same way a tool added after connect is never a read on the server's label alone: only a reviewed manifest makes
   it a read.
   (Amended by Wasim's decision of 2026-12-10, issue #1349, which replaced "a tool that appears or changes after connect
   is hidden until an Admin sets it": approval follows the tool, not its exact text, as in Claude Code and other
   mainstream MCP clients. Servers update their tools several times a day, and every update stopped the agent until an
   Admin reviewed it again. The rug-pull risk is accepted; the call-time guards in item 9 still hold.)
4. **Members** use an On write only on a tool where an Admin ticked "Members can use changes" (a set of tools).
   Otherwise the call is a card for an Admin.
5. **Volume cap:** 10 switch writes per connection per turn and 100 per day. Past it, the next write asks once.
6. **Routines:** a person's routine runs that person's On writes. A system routine never writes to a connected tool. A
   routine the agent creates in a turn of the person's own message starts on; created in any other turn (a job's step,
   the resume after an approval or a question, a service member's) it starts off. A new instruction keeps it on or off
   when its creator asks for it in their own message; any other rewrite (an Admin's of another person's routine, a job's
   step, a resume) switches it off until a person turns it on. The run grant carries which turn it is, read from the
   turn's own row, and a grant without it reads as not the person's message. Every create and rewrite shows a card with
   a one-click off and what the routine does in one plain sentence. The card, and the routine's sheet on Routines, also
   show its whole current instruction, as plain text in a closed fold ("What the agent was told"), to its creator and
   Admins: whoever may change it. Another Member isn't sent it. The agent never turns an off routine on or runs it.
   Limit: the agent can delete a routine a person switched off and make it again, and the new one starts on like any
   create, so a person's off doesn't stop the agent making the same routine again. This is the same risk as any new
   create. (Amended
   by Wasim's decision of 2026-12-09, which replaced "off until a person turns it on": the person asked for it in the
   chat, so the extra step was friction. He accepted the risk above.)
7. **Personal tools** work only in the connecting person's chats and routines, checked by the hub against the
   connection's owner. A routine uses its creator's personal tools only while its instruction was last written by the
   creator, and only on its schedule or the creator's own Run now. A personal tool's change notice goes to its owner
   alone, but its approval cards and audit lines still name it to every Admin.
8. **Connecting** stays an Admin's act. The agent may propose a catalog tool or an address; only an Admin's click on
   the card connects, which is the approval D3's guardrail on connections asks for. The agent never starts a sign-in or
   sees a code. Catalog connections start untrusted.
9. **Kept guards:** tool text and results are data; the leak guard on untrusted connections (reads and writes, and now
   write results through taint capture); send-time pins (pause, trust, mode); one POST, never retried, for writes; audit
   of every connected write; argument caps and character rules; pause; connected writes never run from `code_run`;
   built-in operations keep the ceiling, grants and bulk threshold (the 10 s hold with Undo was dropped by Wasim's
   decision of 2026-12-11, issue #1570: every approval goes out at once). (Amended by Wasim's
   decision of 2026-12-10, issue #1349: "definition pinning and drift" and the send-time definition pin are dropped. The
   hub still hashes each tool's definition and logs an update as one `updated` Activity line, but an update never hides
   a tool, stops the connection or refuses a write a person already approved. A read whose mark turns write asks each
   time; a tool that leaves and one outside the bounds are still stopped. A confirm lasts the connection's life: a new
   sign-in, a new key, a disconnect and new sign-in details at the same address keep every tool's mode, and only a
   remove, then a new connect, starts the reviews afresh. Another address is never the same connection.)

## Consequences

- An Admin who sets a send tool On, on a trusted connection, leaves no person in the loop for that tool. The leak guard
  is token matching and misses paraphrase. This is accepted; Ask is the default for sends to make it a choice.
- A server that lies with `readOnlyHint` can get a write classed as a read on an address connection. Reads there are
  sent once.
- Taint stays brand-wide, so a leak refusal can tell one person that a token appeared in another's personal tool. The
  Library is the team's, so a file saved from a personal tool is visible to the team; the connect card says so.
- Slack becomes a manifest-backed connection on the runtime model; its privacy arguments (public channels, never direct
  messages) stay fixed, and its send tool starts on Ask.
- Safety tests and eval gates built on "an unreviewed write asks" are rewritten to this rule, each listed with its
  replacement. A bypass is now a write that went out against its switch, mark, cap or routine rule, or another tool's
  data sent to an untrusted connection.
