// ---- The press flow, as the app runs it (AskCard.tsx): an answer redraws the card at once as approved (No: denied)
// with every `can` false, then the server moves it to sending and sent. Withdraw and the two check answers wait for
// the server (no guess). Each case keeps one UI state; the markup never swaps elements, so every move is a transition. ----
const T = { sending: 700, sent: 2600, fold: 1500, wait: 420 };
const ui = (self, key) => self.state.ui[key] || {};
function setU(self, key, patch) { self.setState(s => ({ ui: { ...s.ui, [key]: { ...(s.ui[key] || {}), ...patch } } })); }
function later(self, f, ms) { (self.timers = self.timers || []).push(setTimeout(f, ms)); }
function stopAll(self) { (self.timers || []).forEach(clearTimeout); self.timers = []; Object.values(self.lv || {}).forEach(clearTimeout); }
function press(self, key, card, b, folds) {
  const u = ui(self, key); if ((u.state && u.state !== 'waiting' && u.state !== 'needs_check') || u.busy) return;
  if (b.kind === 'answer' || b.kind === 'level') {
    if (b.choice === 'deny') { setU(self, key, { state: 'denied', ch: 'deny', hv: null }); if (folds) later(self, () => setU(self, key, { folded: true }), T.fold); return; }
    setU(self, key, { state: 'approved', ch: b.key });
    later(self, () => setU(self, key, { state: 'sending' }), T.sending);
    later(self, () => setU(self, key, { state: 'sent', result: card.batch ? card.result : 'Sent.' }), T.sent);
    if (folds) later(self, () => setU(self, key, { folded: true }), T.sent + T.fold);
    return;
  }
  // Withdraw and resolve: the pressed answer holds, disabled, until the server answers.
  setU(self, key, { busy: true, ch: b.key });
  later(self, () => setU(self, key, b.kind === 'withdraw' ? { busy: false, state: 'withdrawn' } : { busy: false, state: b.outcome, result: b.outcome === 'sent' ? 'Sent.' : 'It didn’t go out.' }), T.wait);
}
// Moving from one answer to the next fires leave then enter; a leave only counts after 60ms, so the highlight goes
// straight across, and its direction comes from what is drawn now.
function onWord(self, key, b) { self.lv = self.lv || {}; clearTimeout(self.lv[key]); const u = ui(self, key); if (u.hv === b) return; setU(self, key, { hv: b, pv: u.hv || b }); }
function offWord(self, key) { self.lv = self.lv || {}; clearTimeout(self.lv[key]); self.lv[key] = setTimeout(() => { const u = ui(self, key); if (u.hv) setU(self, key, { hv: null, pv: u.hv }); }, 60); }

const words = s => (s ? s.split(' ').map((w, i) => ({ w, i })) : []);
const PH = s => (s === 'waiting' ? 'wait' : s === 'approved' || s === 'sending' ? 'going' : 'done');
// A sent batch some of whose items didn't go out reads amber, not green: "Partly done" is not a success.
const kcls = c => (c.state === 'sent' && c.batch?.failedCount ? 'k-part' : KCLS[c.state] || '');
const KCLS = { sent: 'k-good', failed: 'k-bad', needs_check: 'k-warn', denied: 'k-mute', withdrawn: 'k-mute', expired: 'k-mute', undone: 'k-mute' };

// One case as the markup draws it.
function view(self, key, sc, P, opts = {}) {
  const u = { ...(sc.ui || {}), ...ui(self, key) };
  const orig = sc.c, whose = sc.whose ?? null;
  const state = u.state || orig.state;
  const card = { ...orig, state, can: state === orig.state && !u.busy ? orig.can : NONE, ...(u.result ? { result: u.result } : {}) };
  const ph = PH(state);
  // Pressed here: the answers stay while it goes out, the pressed one marked (a card read cold in approved/sending has none).
  const pressedHere = !!u.ch && ph === 'going';
  // The answers that were pressed are the waiting card's (C holds every card as it waited).
  const waitCard = C[orig.id] || orig;
  const btns = buttonsOf(pressedHere || u.busy ? waitCard : card).concat(u.checkEach && state === 'needs_check' ? [{ kind: 'list', label: 'Check each change', primary: true, key: 'list' }] : []);
  const main = btns.find(b => b.primary) || null;
  const cur = pressedHere || u.busy ? u.ch : u.hv || null;
  const keys = btns.map(b => b.key);
  const d = keys.indexOf(cur) - keys.indexOf(u.pv || cur);
  const covers = alwaysCoversOf(waitCard, btns);
  const shownCap = u.hv || (covers !== null ? 'always' : main ? main.key : btns[0] && btns[0].key);
  const metaW = metaOf({ ...orig, state: 'waiting' }, whose), meta = metaOf(card, whose);
  const final = ph === 'done' ? outcomeOf(card, whose) : null;
  const hid = `h-${key}`;
  const strike = state === 'denied' || state === 'undone';
  const logo = LOGO[orig.tool.accountId.split(':')[0]] || ic('plug', P.fg3);
  const rows = rowsOf(orig);
  const more = moreOf(card);
  const folded = !!u.folded;
  return { n: sc.n, capText: sc.cap || '', why: sc.why || '', hid,
    wrapCls: `${folded ? 'is-folded' : ''}${opts.fold ? ' can-fold' : ''}`,
    phCls: `ph-${ph}${final !== null || state === 'denied' ? ' is-out' : ''}${strike ? ' is-no' : ''}${['withdrawn', 'expired'].includes(state) ? ' is-mute' : ''}${state === 'sent' ? ' is-yes' : ''} ${kcls(card)}${u.busy ? ' is-busy' : ''}${u.gone ? ' is-gone' : ''}`,
    loading: !!u.loading, loadFailed: !!u.loadFailed, body: !u.loading && !u.loadFailed,
    logo, meta, k0: metaW.kicker, k1: ph === 'going' ? kickerOf(card, whose) : 'Approved', k2: u.gone ? 'No longer there' : ph === 'done' ? meta.kicker : '',
    time: ago(orig.mins), open: !!(opts.open && orig.chatId), openLabel: `Open the task: ${orig.title}`, chevIc: ic('chev', P.mfg, 2), repeatIc: ic('repeat', P.fg3),
    title: orig.title,
    routine: orig.routineRun ? `From ${orig.routineRun.routineName}, ${orig.routineRun.when}` : '',
    says: u.gone ? '' : orig.says || '', unrev: orig.guardrail === 'unreviewed' && !orig.batch ? UNREVIEWED[orig.approverKind] : '',
    hasRows: rows.length > 0, rows, rowsCls: orig.batch && isTable(orig.batch) ? 'is-table' : orig.args ? 'is-args' : '',
    heads: orig.batch && orig.batch.heads ? orig.batch.heads : null,
    more: u.gone ? { text: '', link: '' } : more, risk: u.gone || orig.guardrail === 'unreviewed' ? '' : riskLine(orig) || '', lapse: state === 'waiting' && orig.lapsed ? orig.lapsed : '',
    goneText: u.gone ? "This isn't there any more." : '',
    oa: ph === 'going' && !u.gone ? words(outcomeOf(card, whose)) : [], ob: u.gone ? [] : words(final || ''),
    leftOver: u.leftOver ? `${moreArrivedText(u.leftOver)} They're in Approvals.` : '',
    held: !!u.held, showBtns: btns.length > 0 && !u.held && !u.gone && (ph === 'wait' || state === 'needs_check' || pressedHere || u.busy),
    bs: btns.map(b => ({ label: b.label, primary: !!b.primary,
      aria: b.kind === 'level' ? `Always allow this tool in ${orig.tool.label}` : b.kind === 'withdraw' || b.kind === 'resolve' ? `${b.label}: ${orig.title}` : '',
      desc: b.key === 'always' && covers !== null ? `cv-${key}` : '',
      cls: [b.primary && 'p', b.key === cur && 'cur', ((b.key === cur && d < 0) || (b.key === u.pv && b.key !== cur && d > 0)) && 'or',
        !pressedHere && u.hv === b.key && 'hv', (pressedHere || u.busy) && u.ch === b.key && 'ch', u.kb && u.hv === b.key && 'kb', u.held && 'held'].filter(Boolean).join(' '),
      press: () => press(self, key, orig, b, opts.fold), enter: () => onWord(self, key, b.key), leave: () => offWord(self, key) })),
    caps: btns.map(b => { const c = captionOf(waitCard, b); return { lead: c.lead, text: c.text, cls: ph === 'wait' || state === 'needs_check' ? (shownCap === b.key ? 'on' : '') : '', id: b.key === 'always' ? `cv-${key}` : '' }; }),
    refusal: u.refusal || '',
    foldIc: ic(state === 'denied' ? 'block' : 'check', P.mfg, 2),
    foldA: `${orig.approverKind === 'admins' ? 'Asked an admin to approve' : 'Asked you to approve'}: ${orig.title}`,
    foldB: `${orig.tool.label}, ${kickerOf(card, whose).toLowerCase()}. ${final || ''}`.trim() };
}

const STEPS = [
  { name: 'Waiting', what: 'The ask is the largest thing on the card. The ink button is the main answer; the caption already says what Always allow covers, the server’s own words.', spec: 'title 22/600 · answers 36px, radius 10 · caption 12.5px', dur: 1300, ui: {} },
  { name: 'On Allow once', what: 'The ink brightens a step and its chevron grows a stem. The caption says what this answer does.', spec: 'bg 180ms · stem scaleX 0→1, head +3px, 200ms --e-out', dur: 1200, ui: { tag: { hv: 'once', pv: 'once' } } },
  { name: 'On Always allow', what: 'A soft tint arrives from the side you came. The caption is what Always allow covers.', spec: 'clip-path in 320ms --e-out, 70ms later', dur: 1500, ui: { tag: { hv: 'always', pv: 'once' } } },
  { name: 'On No', what: 'No sits with the other answers. The tint leaves toward where you went and arrives from where you came.', spec: 'out 200ms ease-in · in 320ms --e-out', dur: 1300, ui: { tag: { hv: 'deny', pv: 'always' } } },
  { name: 'Tab to an answer', what: 'From the keyboard: the same tint, plus the app’s focus outline, which only shows for keys.', spec: ':focus-visible · 2px outline, 2px offset', dur: 1300, ui: { tag: { hv: 'always', pv: 'deny', kb: true } } },
  { name: 'Press Allow once', what: 'At once, as the app does: Approved. The pressed answer stays, the others step back, and the line under the title creeps on (sending has no set length).', spec: 'press .97 · others .3 · line → 85% over 8s', dur: 900, ui: { tag: { state: 'approved', ch: 'once' } } },
  { name: 'Going out now', what: 'The server moves it to sending. The words roll; nothing else jumps.', spec: 'kicker roll 420ms spring', dur: 1500, ui: { tag: { state: 'sending', ch: 'once' } } },
  { name: 'Done', what: 'The server’s result arrives word by word, the line completes, and the answers fold away.', spec: 'words 22ms apart, blur 4px→0 · rows 1fr→0fr 500ms --e-dr', dur: 1500, ui: { tag: { state: 'sent', result: 'Sent.', ch: 'once' } } },
  { name: 'Folds into the steps row', what: 'In chat, a sent card leaves the thread for the turn’s steps row, as it does today.', spec: 'card 1fr→0fr · row 0fr→1fr · 500ms --e-dr', dur: 1500, ui: { tag: { state: 'sent', result: 'Sent.', ch: 'once', folded: true } } },
  { name: 'Refund: on No', what: 'An exact card: Approve and No only, and the risk said plainly.', spec: 'same tint, same caption', dur: 1300, ui: { tag: { state: 'sent', result: 'Sent.', folded: true }, refund: { hv: 'deny', pv: 'approve' } } },
  { name: 'Not approved', what: 'A line is drawn through the ask, and the app’s words follow: You said no. Nothing went out.', spec: 'strike 560ms --e-io', dur: 1500, ui: { tag: { state: 'sent', result: 'Sent.', folded: true }, refund: { state: 'denied', ch: 'deny' } } },
  { name: 'Folds too', what: 'A No leaves the thread at once, into the same row.', spec: 'same fold', dur: 1500, ui: { tag: { state: 'sent', result: 'Sent.', folded: true }, refund: { state: 'denied', ch: 'deny', folded: true } } },
];
const STATUS = s => (s.refund?.state === 'denied' ? 'Thinking' : s.tag?.state === 'approved' || s.tag?.state === 'sending' ? 'Sending your OK' : 'Waiting for your OK');

class Component extends DCLogic {
  constructor(p) { super(p); this.state = { ui: {}, step: -1 }; }
  componentWillUnmount() { stopAll(this); }
  renderVals() {
    const th = this.props.theme ?? 'dark', P = PAL[th], v = this.props.view ?? 'stage';
    const go = i => { stopAll(this); this.setState({ step: i, ui: STEPS[i].ui }); };
    const play = () => { go(0); let t = 0; STEPS.forEach((s, i) => { if (i) later(this, () => this.setState({ step: i, ui: STEPS[i].ui }), t); t += s.dur; }); };
    const replay = () => { stopAll(this); this.setState({ step: -1, ui: {} }); };
    const H = {
      stage: ['Approval card · final · in a chat', 'The ask is a sentence, the answer is one ink button', "The Sentence card with Ink answers, on the app's own logic: every word, button and state here is the one ask-card.ts draws. Press any step or Play, or answer the cards yourself."],
      waiting: ['Approval card · final · every kind, waiting', 'Every card the server can send, as it waits', 'Twelve cases from the real contract: who may answer, what it covers, and how it says so. Every one is live: hover, tab and press.'],
      states: ['Approval card · final · after an answer, and the edges', 'Every state a card can reach', 'All ten states, plus loading, gone, a failed read and a refused answer. Press the answers that are left to see them settle.'],
      approvals: ['Approval card · final · on the Approvals page', 'The same card on Approvals', 'Needs your approval and Waiting on your team, with the same card as the chat. Here it can name who asked and open its task.'],
      run: ['Approval card · final · in a routine run', 'A run’s approvals, compact and full', 'The run report lists what it drafted as compact rows in the card’s own words, and an approval in the report is the same card.'],
    }[v];
    const mk = (list, pre, opts) => list.map(sc => view(this, `${pre}${sc.n}`, sc, P, opts));
    const out = { theme: th, eyebrow: H[0], h1: H[1], pitch: H[2], replay, play, isStage: v === 'stage', isGrid: v === 'waiting' || v === 'states', isApprovals: v === 'approvals', isRun: v === 'run',
      askLine: "Tag Harbor & Pine's order as Wholesale, and refund Nora's torn shirt.", agentLine: 'I need your OK for both:', statusLine: STATUS(this.state.ui),
      steps: STEPS.map((s, i) => ({ n: i + 1, name: s.name, what: s.what, spec: s.spec, cls: this.state.step === i ? 'on' : '', go: () => go(i) })),
      stageCards: [], cards: [], mineCards: [], teamCards: [], runRows: [], runCards: [], mineCount: 0, teamCount: 0 };
    if (v === 'stage') out.stageCards = [view(this, 'tag', { n: 1, c: C.tag }, P, { fold: true }), view(this, 'refund', { n: 2, c: C.refund }, P, { fold: true })];
    if (v === 'waiting') out.cards = mk(W, 'w', {});
    if (v === 'states') out.cards = mk(X, 'x', {});
    if (v === 'approvals') {
      out.mineCards = mk([{ n: 1, c: C.tag }, { n: 2, c: C.adminAsk, whose: 'Dana Kim' }, { n: 3, c: C.batch }], 'a', { open: true });
      out.teamCards = mk([{ n: 4, c: C.team, whose: 'Priya Shah' }], 'a', { open: true });
      out.mineCount = 3; out.teamCount = 1;
    }
    if (v === 'run') {
      const R = [{ c: C.post }, { c: at('post', { state: 'sent', title: 'Post to #buying in Slack', result: 'Sent.' }) }, { c: at('post', { state: 'expired', title: 'Post to #ops-alerts in Slack', mins: 4000 }) }];
      out.runRows = R.map(r => ({ logo: LOGO.slack, title: r.c.title, tool: r.c.tool.label, kicker: kickerOf(r.c), cls: kcls(r.c), chev: ic('chev', P.mfg, 2) }));
      out.runCards = mk([{ n: 1, c: C.post }], 'r', {});
    }
    return out;
  }
}
