// ---- The approval card, final: the app's own card logic (app/src/screens/chat/ask-card.ts on main), ported line for
// line so every word, button and state the mockup draws is one the app draws. Sample data is the demo's
// (app/src/agent/sample-data/actions.json), in the real ActionCard shape (app/shared/contract/actions.ts). ----
const uri = s => 'data:image/svg+xml;utf8,' + encodeURIComponent(s);
const LOGO = { shopify: uri(__SHOPIFY__), slack: uri(__SLACK__) };
const IC = {
  plug: '<path d="M9 3.8v4.4M15 3.8v4.4M6.5 8.2h11v3.3a5.5 5.5 0 0 1-11 0zM12 17v3.4"/>',
  repeat: '<path d="M17 4.5 19.5 7 17 9.5"/><path d="M5 11.5V10a3 3 0 0 1 3-3h11.5M7 19.5 4.5 17 7 14.5"/><path d="M19 12.5V14a3 3 0 0 1-3 3H4.5"/>',
  chev: '<path d="m9.5 6 6 6-6 6"/>',
  check: '<path d="m5.5 12.5 4.2 4.2 8.8-9.4"/>',
  block: '<circle cx="12" cy="12" r="8.6"/><path d="m6 6 12 12"/>',
};
const ic = (name, col, w = 1.8) => uri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${IC[name]}</svg>`);
const PAL = { dark: { fg: '#ededef', fg3: '#a6a6b0', mfg: '#9898a2' }, light: { fg: '#151517', fg3: '#5a5a62', mfg: '#66666e' } };
const fmt = n => n.toLocaleString('en-US');
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// ---- ask-card.ts, ported ----
const GUARDRAIL_TEXT = { money: 'Moves money', customer: 'Reaches customers', destructive: "Can't be taken back", access: 'Changes who has access', bulk: 'Changes many records', count: 'Past an auto-approval limit', unreviewed: 'Needs a closer look', browser: 'Needs a closer look' };
function kickerOf(card, whose = null) {
  switch (card.state) {
    case 'waiting':
      if (card.approverKind === 'admins') {
        if (card.can.approve) return whose === null ? "Needs an admin's approval" : `${cap(whose)} asks an admin`;
        return `Waiting for ${whose ?? card.waitingFor ?? 'an admin'}`;
      }
      if (whose !== null) return `Waiting for ${whose}`;
      return card.kind === 'exact' ? 'Needs your approval' : 'Your Inhouse agent asks first';
    case 'approved': return 'Approved';
    case 'sending': return 'Going out now';
    case 'sent': return card.batch?.failedCount ? 'Partly done' : 'Done';
    case 'failed': return "Didn't go out";
    case 'needs_check': return 'Needs a check';
    case 'undone': return 'Taken back';
    case 'denied': return 'Not approved';
    case 'withdrawn': return 'Withdrawn';
    case 'expired': return 'Expired';
  }
}
function factsOf(card) {
  const facts = [card.tool.label];
  if (card.records > 1) facts.push(`${fmt(card.records)} records`);
  if (card.reachesCustomer && card.guardrail !== 'customer') facts.push('Reaches customers');
  if (!card.reversible && card.guardrail !== 'destructive') facts.push("Can't be taken back");
  if (card.guardrail) facts.push(GUARDRAIL_TEXT[card.guardrail]);
  return facts;
}
function outcomeOf(card, whose = null) {
  const admins = card.approverKind === 'admins';
  switch (card.state) {
    case 'waiting': return null;
    case 'approved': case 'sending': return card.batch ? "They're going out now." : "It's going out now.";
    case 'sent': { const f = card.batch?.failedCount; return f ? `${(card.result ?? 'Sent').replace(/\.$/, '')}. ${fmt(f)} didn’t go out.` : card.result ?? null; }
    case 'failed': case 'needs_check': return card.result ?? null;
    case 'undone': return admins ? 'It was taken back. Nothing went out.' : `${whose === null ? 'You' : cap(whose)} took it back. Nothing went out.`;
    case 'denied': return admins ? "It wasn't approved. Nothing went out." : `${whose === null ? 'You' : cap(whose)} said no. Nothing went out.`;
    case 'withdrawn': return card.lapsed ?? 'It was withdrawn. Nothing went out.';
    case 'expired': return card.lapsed ?? 'No one answered in 7 days. Nothing went out.';
  }
}
const ALWAYS_ALLOW_TOOL = 'Always allow this tool';
const alwaysLabel = card => (card.alwaysForRoutine ? 'Always allow for this routine' : 'Always allow');
function buttonsOf(card) {
  const { can } = card, out = [];
  if (card.state === 'waiting') {
    const ask = card.kind === 'ask' && !card.batch;
    const nudge = ask && card.nudgeAlways && can.alwaysAllow;
    const always = ask && can.alwaysAllow ? { kind: 'answer', choice: 'always', label: alwaysLabel(card), primary: nudge, key: 'always' } : null;
    if (always && nudge) out.push(always);
    if (ask && can.allowOnce) out.push({ kind: 'answer', choice: 'once', label: 'Allow once', primary: !nudge, key: 'once' });
    if (always && !nudge) out.push(always);
    if (!ask && can.approve) out.push({ kind: 'answer', choice: 'approve', label: card.batch ? batchApproveLabel(card.batch) : 'Approve', primary: true, key: 'approve' });
    if (!ask && can.approve && card.levelTool && !card.batch) out.push({ kind: 'level', label: ALWAYS_ALLOW_TOOL, primary: false, key: 'level' });
    if (can.deny) out.push({ kind: 'answer', choice: 'deny', label: 'No', primary: false, key: 'deny' });
    if (can.withdraw) out.push({ kind: 'withdraw', label: 'Withdraw', primary: false, key: 'withdraw' });
  }
  if (card.state === 'needs_check' && can.resolve && !card.batch) {
    out.push({ kind: 'resolve', outcome: 'sent', label: 'It went out', primary: false, key: 'sent' });
    out.push({ kind: 'resolve', outcome: 'failed', label: "It didn't go out", primary: false, key: 'failed' });
  }
  return out;
}
const unitsText = (n, label) => `${fmt(n)} ${n === 1 && label.endsWith('s') ? label.slice(0, -1) : label}`;
const coversText = b => (b.totals.amount ? `${unitsText(b.totals.units, b.totals.unitsLabel)}, ${b.totals.amount}` : unitsText(b.totals.units, b.totals.unitsLabel));
const countsAgree = b => b.totals.records === b.itemCount;
const itemsText = (b, n = b.itemCount) => (countsAgree(b) ? fmt(n) : `${fmt(n)} ${n === 1 ? 'change' : 'changes'}`);
const moreItemsText = (b, n) => (countsAgree(b) ? `and ${fmt(n)} more` : `and ${fmt(n)} more ${n === 1 ? 'change' : 'changes'}`);
const batchApproveLabel = b => (b.itemCount === 1 ? 'Approve' : `Approve all ${itemsText(b)}`);
function coversLine(b) {
  if (b.itemCount > 1 && countsAgree(b) && b.totals.units === b.itemCount && !b.totals.amount) return `One approval covers all ${fmt(b.itemCount)}`;
  const inChanges = b.itemCount > 1 && !countsAgree(b) ? ` in ${itemsText(b)}` : '';
  return `One approval covers ${unitsText(b.totals.units, b.totals.unitsLabel)}${inChanges}${b.totals.amount ? `, ${b.totals.amount}` : ''}`;
}
const isTable = b => b.heads !== undefined;
const tableTotal = b => `${fmt(b.itemCount)} ${b.itemCount === 1 ? 'change' : 'changes'} · ${coversText(b)}`;
const CARD_ROWS = 2;
function showsFullList(card) {
  if (!card.batch || card.batch.itemCount === 0) return false;
  return card.batch.itemCount > CARD_ROWS || ['sending', 'sent', 'failed', 'needs_check'].includes(card.state);
}
const alwaysCoversOf = (card, buttons) => (card.alwaysCovers !== undefined && buttons.some(b => b.key === 'always') ? card.alwaysCovers : null);
const moreArrivedText = n => `${fmt(n)} more arrived while you looked. ${n === 1 ? 'It waits' : 'They wait'} for ${n === 1 ? 'its' : 'their'} own approval.`;
// DESIGN CHANGE (the one logic change): the risk facts read as a sentence, "Moves money, reaches customers, can't be
// taken back.", instead of being joined with " · ". Same facts, same order (riskLine in ask-card.ts).
function riskLine(card) {
  if (card.batch || card.guardrail === 'unreviewed') return null;
  const f = factsOf(card).slice(1).filter(x => !x.endsWith(' records'));
  return f.length ? f.map((x, i) => (i ? x.charAt(0).toLowerCase() + x.slice(1) : x)).join(', ') + '.' : null;
}
// The meta line over the title: subtitleOf's two parts, drawn apart (no "·" between them). The tool is always named, so
// "Dana Kim asks an admin" also gets its tool (subtitleOf drops it there).
function metaOf(card, whose) {
  const tool = card.tool.label;
  if (card.state !== 'waiting') return { tool, kicker: kickerOf(card, whose), warn: card.state === 'needs_check' };
  // A waiting batch says what one approval covers; a table says its total (tableTotal, joined with a comma here too).
  if (card.batch && whose === null && card.approverKind !== 'admins') return { tool, kicker: isTable(card.batch) ? tableTotal(card.batch).replace(' · ', ', ') : coversLine(card.batch), warn: false };
  return { tool, kicker: kickerOf(card, whose), warn: false };
}
// Rows: the store's facts first, then the server's lines (or a custom tool's inputs), two at most (SingleRows in AskCard.tsx).
function rowsOf(card) {
  if (card.batch) return card.batch.firstRows.slice(0, CARD_ROWS).map(r => ({ ref: r.ref, label: '', main: r.main, sub: r.sub || '', amount: r.amount || '' }));
  if (card.says) return [];
  const det = (card.detail?.rows || []).map(r => ({ ref: r.order, label: '', main: r.customer, sub: '', amount: r.amount || '' }));
  const lines = card.args ? card.args.map(a => ({ ref: '', label: a.k, main: a.v, sub: '', amount: '' })) : card.lines.map(l => ({ ref: '', label: '', main: l, sub: '', amount: '' }));
  return [...det, ...lines].slice(0, CARD_ROWS);
}
function moreOf(card) {
  if (card.batch) {
    const n = card.batch.itemCount - Math.min(card.batch.itemCount, CARD_ROWS);
    return { text: n > 0 ? moreItemsText(card.batch, n) : '', link: showsFullList(card) ? `See all ${fmt(card.batch.itemCount)}` : '' };
  }
  if (card.says) { const n = card.args ? card.args.length : card.lines.length; return { text: `${n} ${n === 1 ? 'input' : 'inputs'}`, link: 'Show more' }; }
  const all = (card.detail?.rows || []).length + (card.args ? card.args.length : card.lines.length);
  const n = all - Math.min(all, CARD_ROWS);
  return n > 0 ? { text: `and ${n} more`, link: `Show ${n} more` } : { text: '', link: '' };
}
const UNREVIEWED = { admins: "Inhouse hasn't reviewed this custom tool yet, so an admin approves each use.", person: "Inhouse hasn't reviewed this custom tool yet, so each use needs its own approval." };
// The caption under the answers: what the one you're on will do. "Always allow covers …" is the server's own line
// (alwaysCovers); the others are new, fixed client words.
function captionOf(card, b) {
  if (b.key === 'always') return card.alwaysCovers !== undefined ? { lead: `${alwaysLabel(card)} covers `, text: card.alwaysCovers } : { lead: '', text: "Your Inhouse agent won't ask next time." };
  const t = {
    once: 'Just this one. It asks again next time.',
    approve: card.batch ? `Sends the ${itemsText(card.batch)} on this card. Any that arrive later wait for their own approval.` : 'It goes out now, exactly as shown.',
    level: `Approves this use and sets ${card.levelTool?.name ?? 'this tool'} to Always allow.`,
    deny: 'Nothing goes out.',
    withdraw: 'Takes your request back. Nothing goes out.',
    sent: 'Marks it as sent.',
    list: 'Opens every change, to say for each whether it went out.',
    failed: 'Marks it as not sent.',
  }[b.key];
  return { lead: '', text: t || '' };
}
const ago = (min) => (min === 0 ? 'now' : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`);

// ---- Sample cards (the demo's data, in the ActionCard shape) ----
const SHOPIFY = { accountId: 'shopify:northline-outdoor', label: 'Shopify' };
const SLACK = { accountId: 'slack:northline', label: 'Slack' };
const LARK = { accountId: 'mcp:larkdesk', label: 'Larkdesk' };
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false };
const ASK = { ...NONE, allowOnce: true, alwaysAllow: true, deny: true };
const EXACT = { ...NONE, approve: true, deny: true };
const base = { rev: 1, lines: [], records: 1, reachesCustomer: false, reversible: true, chatId: 'order-tags', askedBy: 'me', nudgeAlways: false, approverKind: 'person', can: NONE };
const tagRow = { order: '#4512', customer: 'Harbor & Pine', amount: '$1,248.00' };
const C = {
  tag: { ...base, id: 'tag', kind: 'ask', state: 'waiting', title: 'Add a tag to order 4512', tool: SHOPIFY, lines: ['Tag: Wholesale'], detail: { rows: [tagRow] }, can: ASK, mins: 0,
    alwaysCovers: 'tagging orders “Wholesale”, up to 50 a day, 5 orders at a time. Other tags still ask.', result: 'Sent.' },
  post: { ...base, id: 'post', kind: 'ask', state: 'waiting', title: 'Post to #ops-alerts in Slack', tool: SLACK, reversible: false, chatId: null, can: ASK, nudgeAlways: true, alwaysForRoutine: true, mins: 2,
    lines: ['Reorder list for Monday is ready: 3 SKUs are under their reorder point. See the Monday reorder list.'],
    routineRun: { routineName: 'Monday reorder list', when: 'today 7:30 AM' },
    alwaysCovers: 'posting to #ops-alerts, up to 50 a day, in this routine only. It ends if the routine’s instruction changes.', result: 'Sent.' },
  refund: { ...base, id: 'refund', kind: 'exact', state: 'waiting', title: 'Refund $238.00 (USD) on order 4838', tool: SHOPIFY, reachesCustomer: true, reversible: false, guardrail: 'money', can: EXACT, mins: 4,
    lines: ['1 item, shipping $0.00.', '1 × line 48381', 'Restock the items: no.', 'The customer gets Shopify’s refund email: no.'], detail: { rows: [{ order: '#4838', customer: 'Nora Lindqvist', amount: '$238.00' }] }, result: 'Sent.' },
  adminAsk: { ...base, id: 'adminAsk', kind: 'exact', state: 'waiting', title: 'Refund $238.00 (USD) on order 4838', tool: SHOPIFY, reachesCustomer: true, reversible: false, guardrail: 'money', can: EXACT, approverKind: 'admins', chatId: null, askedBy: 'dana', mins: 9,
    lines: ['1 item, shipping $0.00.', '1 × line 48381', 'Restock the items: no.', 'The customer gets Shopify’s refund email: no.'], detail: { rows: [{ order: '#4838', customer: 'Nora Lindqvist', amount: '$238.00' }] } },
  mine: { ...base, id: 'mine', kind: 'exact', state: 'waiting', title: 'Refund $96.50 (USD) on order 4861', tool: SHOPIFY, reachesCustomer: true, reversible: false, guardrail: 'money', approverKind: 'admins', waitingFor: 'an admin', mins: 12,
    can: { ...NONE, withdraw: true }, lines: ['1 item, shipping $0.00.', 'Restock the items: no.'], detail: { rows: [{ order: '#4861', customer: 'Sam Reed', amount: '$96.50' }] } },
  batch: { ...base, id: 'batch', kind: 'exact', state: 'waiting', title: 'Tag 450 orders as “VIP”', tool: SHOPIFY, records: 450, guardrail: 'bulk', can: EXACT, mins: 1, chatId: 'vip-tags',
    batch: { itemCount: 450, totals: { records: 450, units: 450, unitsLabel: 'orders' }, firstRows: [{ ref: '#3901', main: 'Alex Moore', sub: 'Add tag VIP', amount: '$642.10' }, { ref: '#3902', main: 'Priya Shah', sub: 'Add tag VIP', amount: '$1,208.00' }] }, result: 'Sent. 450 of 450 went out' },
  table: { ...base, id: 'table', kind: 'exact', state: 'waiting', title: 'Restock 12 items', tool: SHOPIFY, records: 12, guardrail: 'count', can: EXACT, mins: 11, chatId: 'ridge',
    batch: { itemCount: 12, heads: { ref: 'Item', change: 'Where and why', amount: 'Stock' }, totals: { records: 12, units: 2400, unitsLabel: 'stock units' },
      firstRows: [{ ref: '8001', main: 'Location 601, stock received', amount: '+20' }, { ref: '8002', main: 'Location 601, stock received', amount: '+40' }] } },
  tool: { ...base, id: 'tool', kind: 'exact', state: 'waiting', title: 'Close ticket in Larkdesk', tool: LARK, reversible: false, guardrail: 'unreviewed', can: EXACT, mins: 0, chatId: 'ticket-refund',
    levelTool: { name: 'close_ticket' }, args: [{ k: 'Ticket id', v: '5102' }, { k: 'Status', v: '“solved”' }, { k: 'Customer note', v: 'Hi Maya, your refund of $64.00 for order 4807 has gone back to your card.' }, { k: 'Notify customer', v: 'true' }] },
  says: { ...base, id: 'says', kind: 'exact', state: 'waiting', title: 'Create an issue in Linear', tool: { accountId: 'mcp:linear', label: 'Linear' }, guardrail: 'count', can: EXACT, mins: 3, chatId: 'ridge',
    says: 'Create an issue in the Ops team called “Ridge 40 seam check”, assigned to Dana Kim.', lines: ['team: "Ops"', 'title: "Ridge 40 seam check"', 'assignee: "Dana Kim"'] },
  lapsed: { ...base, id: 'lapsed', kind: 'ask', state: 'waiting', title: 'Remove a tag from order 4470', tool: SHOPIFY, can: ASK, mins: 40, lines: ['Tag: Hold'], detail: { rows: [{ order: '#4470', customer: 'Owen Pratt', amount: '$312.50' }] },
    lapsed: 'Your Inhouse agent was paused, so this needs your approval again.', alwaysCovers: 'removing the tag “Hold” from orders, up to 50 a day, 5 orders at a time. Other tags still ask.' },
  team: { ...base, id: 'team', kind: 'ask', state: 'waiting', title: 'Remove a tag from order 4470', tool: SHOPIFY, can: NONE, askedBy: 'priya', chatId: null, mins: 25, lines: ['Tag: Hold'], detail: { rows: [{ order: '#4470', customer: 'Owen Pratt', amount: '$312.50' }] } },
};
const at = (k, patch) => ({ ...C[k], ...patch });
const S = {
  sending: at('tag', { state: 'sending', can: NONE }),
  sent: at('tag', { state: 'sent', can: NONE, result: 'Sent.' }),
  partly: at('batch', { state: 'sent', can: NONE, title: 'Tag 450 orders as “Loyalty”', result: 'Sent. 447 of 450 went out', batch: { ...C.batch.batch, failedCount: 3, firstRows: [{ ref: '#4101', main: 'Nina Alvarez', sub: 'Add tag Loyalty', amount: '$412.00' }, { ref: '#4102', main: 'Theo Brandt', sub: 'Add tag Loyalty', amount: '$389.50' }] } }),
  failed: at('refund', { state: 'failed', can: NONE, result: 'It didn’t go out.' }),
  check: at('tag', { state: 'needs_check', can: { ...NONE, resolve: true }, title: 'Add a tag to order 4377', lines: ['Tag: Gift'], detail: { rows: [{ order: '#4377', customer: 'Mia Torres', amount: '$189.00' }] }, result: 'It isn’t clear whether this went out. Check in the tool, then say whether it did.' }),
  checkBatch: at('batch', { state: 'needs_check', can: { ...NONE, resolve: true }, result: 'Part of this went out. Orders 3901, 3902 went out. Order 3907 is unclear. Check in the tool, then say whether it went out.' }),
  denied: at('refund', { state: 'denied', can: NONE }),
  withdrawn: at('tag', { state: 'withdrawn', can: NONE, lapsed: 'The tool’s connection changed, so this was withdrawn. Ask the agent to propose it again.' }),
  expired: at('post', { state: 'expired', can: NONE, lapsed: undefined }),
};
// Each case: the card, whose it is (null: the viewer's own), and the UI state it is drawn in.
const W = [
  { n: 1, c: C.tag, cap: 'Ask card', why: 'An operation a grant can cover. Allow once is the main answer; the caption says what Always allow covers.' },
  { n: 2, c: C.post, cap: 'Routine ask, nudged', why: 'Allowed once 3 times in 30 days, so Always allow comes first. The routine line opens the run.' },
  { n: 3, c: C.refund, cap: 'Exact card', why: 'Money, customers, no undo: Approve and No only, with the risk said plainly.' },
  { n: 4, c: C.adminAsk, whose: 'Dana Kim', cap: "Admins card, as an admin sees it", why: 'Any admin answers; first answer wins. Names who asked.' },
  { n: 5, c: C.mine, cap: 'Admins card, as its asker sees it', why: 'A member waits for an admin and can take it back.' },
  { n: 6, c: C.batch, cap: 'Batch list', why: 'One answer covers exactly the 450 on the card. Two rows, then See all.' },
  { n: 7, c: C.table, cap: 'Batch table', why: 'Rows are quantities, so it shows its column heads and total.' },
  { n: 8, c: C.tool, cap: 'Custom tool nobody reviewed, admin', why: 'Its inputs as label and value; an admin may also set the tool to Always allow.' },
  { n: 9, c: C.says, cap: 'Connected tool that says what it does', why: 'A plain sentence first; every input waits behind Show more.' },
  { n: 10, c: C.lapsed, cap: 'Asks again', why: 'It was approved, then the agent was paused: the reason shows in amber.' },
  { n: 11, c: C.team, whose: 'Priya Shah', cap: "A teammate's card (Approvals)", why: 'For reading only: no answers here.' },
  { n: 12, c: C.refund, ui: { refusal: 'This changed before your answer arrived. Here it is now.' }, cap: 'Answer refused', why: 'Someone answered first, or it changed: the card says so under the answers.' },
];
const X = [
  { n: 1, c: S.sending, ui: { ch: 'once' }, cap: 'Going out', why: 'Pressed here: that answer stays, the others step back, and the line under the title creeps on until it lands.' },
  { n: 2, c: S.sent, cap: 'Done', why: 'The server’s result arrives word by word. In chat the card then folds into the steps row.' },
  { n: 3, c: S.partly, cap: 'Partly done', why: 'A batch where some didn’t go out stays in view, with See all.' },
  { n: 4, c: S.failed, cap: "Didn't go out", why: 'Stays in the thread, so it can be asked again.' },
  { n: 5, c: S.check, cap: 'Needs a check', why: 'It isn’t clear whether it went out. Both answers are equal.' },
  { n: 6, c: S.checkBatch, ui: { checkEach: true }, cap: 'Needs a check, batch', why: 'Unclear items are settled one at a time in the full list.' },
  { n: 7, c: S.denied, cap: 'Not approved', why: 'A line is drawn through the ask. Nothing went out.' },
  { n: 8, c: S.withdrawn, cap: 'Withdrawn', why: 'The server’s reason, in its words.' },
  { n: 9, c: S.expired, cap: 'Expired', why: 'No one answered in 7 days.' },
  { n: 10, c: C.batch, ui: { leftOver: 12, state: 'sending', ch: 'approve' }, cap: 'More arrived while you looked', why: 'The answer covered the 450 shown; 12 new ones wait for their own approval.' },
  { n: 11, c: C.tag, ui: { held: true }, cap: "Couldn't refresh", why: 'Drawn from an earlier read; its answers wait until a fresh read lands.' },
  { n: 12, c: C.tag, ui: { gone: true }, cap: 'No longer there', why: 'It was removed after it was read.' },
  { n: 13, c: C.tag, ui: { loading: true }, cap: 'Loading', why: 'The first read, before the card is known.' },
  { n: 14, c: C.tag, ui: { loadFailed: true }, cap: "Couldn't load", why: 'The first read failed.' },
];
