-- Stage 1 M5-R (section 6 of the M5 plan; N54 to N71): every table and column Proactive mode needs, in one migration.
-- Purely additive: eight new tables, nine new columns on existing tables (each with a constant default), three indexes.
-- No table is rebuilt, no CHECK on an existing column changes and no row is seeded (a missing `proactive_gate` row is
-- off, N54). Nothing writes any of it until the package that owns each part fills its code; the product build keeps
-- `PROACTIVE_ON` off through M5 (server/proactive/switch.ts). People by member id only. Forward only.
--
-- `proactive_gate` (N54, M5-S): the brand's one switch, budget and quiet hours. One row, `id = 1`, created on the first
-- write; no row is off. `epoch` bumps on every off and on a restore (ops/backup/reconcile/proactive.ts); a background
-- outbox row carries the epoch it was made under. `budget_micro` is micro-USD (the ledger's unit); its bounds ($10 to
-- the code constant `MAX_PROACTIVE_BUDGET`) are the handler's, so a later maximum needs no rebuild. `budget_set_by`: the
-- Admin who last set or raised it (Q12). On only with a budget an Admin set. `stamp`: the write's guard, as the ledger's.
CREATE TABLE proactive_gate (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  epoch INTEGER NOT NULL CHECK (epoch >= 0),
  budget_micro INTEGER CHECK (budget_micro IS NULL OR budget_micro >= 0),
  budget_set_by TEXT,
  quiet_from TEXT NOT NULL CHECK (quiet_from GLOB '[01][0-9]:[0-5][0-9]' OR quiet_from GLOB '2[0-3]:[0-5][0-9]'),
  quiet_to TEXT NOT NULL CHECK (quiet_to GLOB '[01][0-9]:[0-5][0-9]' OR quiet_to GLOB '2[0-3]:[0-5][0-9]'),
  brief_at TEXT NOT NULL CHECK (brief_at GLOB '[01][0-9]:[0-5][0-9]' OR brief_at GLOB '2[0-3]:[0-5][0-9]'),
  rev INTEGER NOT NULL CHECK (rev >= 1),
  updated_by TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  stamp TEXT,
  CHECK (enabled = 0 OR (budget_micro > 0 AND budget_set_by IS NOT NULL))
);

-- `watch_checks` (N56, M5-W): the watchlist. A check is a script the agent suggested and an Admin accepted; the script,
-- its hash and the tools its dry run called (`tools_json`) are never changed after the suggestion. `rule_json` (N60),
-- `watch_json` (the fields that move a finding's fingerprint, N62) and `entity` are the server's to read. `removed_at_ms`
-- is set with `state = 'removed'` (a soft removal, route 187): retention removes a removed check 30 days later.
CREATE TABLE watch_checks (
  id TEXT PRIMARY KEY CHECK (id GLOB 'wc_*' AND length(id) = 25),
  state TEXT NOT NULL CHECK (state IN ('suggested', 'active', 'declined', 'removed')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 140),
  mode TEXT NOT NULL CHECK (mode IN ('threshold', 'triage')),
  script TEXT NOT NULL CHECK (length(script) BETWEEN 1 AND 8000),
  script_hash TEXT NOT NULL CHECK (length(script_hash) = 64),
  tools_json TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  entity TEXT NOT NULL CHECK (length(entity) BETWEEN 1 AND 64),
  watch_json TEXT NOT NULL,
  every_min INTEGER NOT NULL CHECK (every_min BETWEEN 30 AND 1440),
  urgent INTEGER NOT NULL CHECK (urgent IN (0, 1)),
  may_act INTEGER NOT NULL CHECK (may_act IN (0, 1)),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  suggested_by TEXT,
  suggested_chat TEXT,
  accepted_by TEXT,
  accepted_at_ms INTEGER,
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev >= 1),
  next_due_ms INTEGER,
  last_poll_ms INTEGER,
  last_status TEXT CHECK (last_status IS NULL OR last_status IN ('complete', 'incomplete', 'failed', 'paused')),
  created_at_ms INTEGER NOT NULL,
  removed_at_ms INTEGER,
  stamp TEXT,
  CHECK ((accepted_by IS NULL) = (accepted_at_ms IS NULL)),
  CHECK ((state = 'removed') = (removed_at_ms IS NOT NULL))
);
CREATE INDEX watch_checks_due ON watch_checks(next_due_ms) WHERE state = 'active' AND enabled = 1;

-- `findings` (N62, M5-D): one row per check and entity (`dedupe_key`, the SHA-256 of `<check_id>|<entity_key>` from the
-- server's rows), updated in place. `fields_json` holds the rule's field and the `watch` fields only (at most 2 KB);
-- `episode` counts reopenings, and a ping and a run happen once per episode (`pinged_episode`, `run_episode`). An open
-- finding is never removed by retention; a resolved one goes by `last_changed_ms` (the steps period).
CREATE TABLE findings (
  id TEXT PRIMARY KEY CHECK (id GLOB 'fd_*' AND length(id) = 25),
  dedupe_key TEXT NOT NULL UNIQUE CHECK (length(dedupe_key) = 64),
  check_id TEXT NOT NULL,
  entity_key TEXT NOT NULL CHECK (length(entity_key) BETWEEN 1 AND 200),
  episode INTEGER NOT NULL CHECK (episode >= 1),
  state TEXT NOT NULL CHECK (state IN ('open', 'resolved')),
  urgent INTEGER NOT NULL CHECK (urgent IN (0, 1)),
  fields_json TEXT NOT NULL CHECK (length(CAST(fields_json AS BLOB)) <= 2048),
  prev_fields_json TEXT CHECK (prev_fields_json IS NULL OR length(CAST(prev_fields_json AS BLOB)) <= 2048),
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  verdict TEXT NOT NULL CHECK (verdict IN ('tell', 'ask', 'act')),
  status TEXT NOT NULL CHECK (status IN ('none', 'run_waiting', 'run_started', 'handled', 'needs_decision', 'not_handled')),
  pinged_episode INTEGER NOT NULL DEFAULT 0 CHECK (pinged_episode >= 0),
  run_episode INTEGER NOT NULL DEFAULT 0 CHECK (run_episode >= 0),
  first_seen_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  last_changed_ms INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev >= 1),
  stamp TEXT
);
CREATE INDEX findings_check ON findings(check_id, state);

-- `proactive_briefs` (N69, M5-B): one brief per local date, built by the server from rows (no model). Never written on a
-- day with nothing to say.
CREATE TABLE proactive_briefs (
  local_date TEXT PRIMARY KEY CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  body_json TEXT NOT NULL,
  built_at_ms INTEGER NOT NULL
);

-- `proactive_slack_channels` (N64, M5-K, routes 189 and 190): the public channels background work may read, separate from
-- the notices list (listing a channel to read never lets the agent post there). A removed channel keeps its row with
-- `removed_at_ms`, so the list's revision (the largest `rev`) never goes back and a stale save can't pass.
CREATE TABLE proactive_slack_channels (
  channel_id TEXT PRIMARY KEY CHECK (channel_id GLOB 'C[A-Z0-9]*' AND channel_id NOT GLOB '*[^A-Z0-9]*' AND length(channel_id) >= 9),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  added_by TEXT NOT NULL,
  added_at_ms INTEGER NOT NULL,
  removed_at_ms INTEGER,
  rev INTEGER NOT NULL CHECK (rev >= 1)
);

-- `proactive_runs` (N70, M5-E1 and M5-E2): a background run's pinned target, from the claim to its end. At most one open
-- (claimed or started) at a time: the unique index on a value every open row shares. `ended_at_ms` is set when it
-- leaves the open states (ended, lost, refused), and retention ages it from there.
CREATE TABLE proactive_runs (
  id TEXT PRIMARY KEY,
  finding_id TEXT NOT NULL,
  episode INTEGER NOT NULL CHECK (episode >= 1),
  epoch INTEGER NOT NULL CHECK (epoch >= 0),
  check_rev INTEGER NOT NULL CHECK (check_rev >= 1),
  state TEXT NOT NULL CHECK (state IN ('claimed', 'started', 'ended', 'lost', 'refused')),
  chat_id TEXT,
  client_key TEXT,
  run_id TEXT,
  turn_id TEXT,
  claimed_at_ms INTEGER NOT NULL,
  started_at_ms INTEGER,
  ended_at_ms INTEGER,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('handled', 'needs_decision', 'nothing')),
  stamp TEXT,
  CHECK ((state IN ('claimed', 'started')) = (ended_at_ms IS NULL))
);
CREATE UNIQUE INDEX proactive_runs_open ON proactive_runs(state IN ('claimed', 'started')) WHERE state IN ('claimed', 'started');

-- `usage_calls` (N58, M5-L and M5-T): the triage calls' journal, against the pool's month row and its day. A call holds
-- its bounded worst case, then settles from its usage, or is released only when proven unsent.
CREATE TABLE usage_calls (
  call_id TEXT PRIMARY KEY,
  month TEXT NOT NULL REFERENCES usage_months(month),
  pool_day TEXT NOT NULL CHECK (pool_day GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  reserved_micro INTEGER NOT NULL CHECK (reserved_micro >= 0),
  settled_micro INTEGER NOT NULL DEFAULT 0 CHECK (settled_micro >= 0),
  state TEXT NOT NULL CHECK (state IN ('held', 'settled', 'released')),
  created_at_ms INTEGER NOT NULL,
  settled_at_ms INTEGER,
  stamp TEXT,
  CHECK ((state = 'held') = (settled_at_ms IS NULL))
);
CREATE INDEX usage_calls_day ON usage_calls(pool_day);

-- `usage_pool_days` (N58, M5-L): the pool's pace, one row per brand-local day. The day is fixed at reserve (stored on the
-- turn or call), so a zone edit never re-buckets an admitted call. The pool's month rows are ordinary `usage_months`
-- rows keyed `<YYYY-MM>:proactive`: no table change.
CREATE TABLE usage_pool_days (
  day TEXT PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  reserved_micro INTEGER NOT NULL DEFAULT 0 CHECK (reserved_micro >= 0),
  spent_micro INTEGER NOT NULL DEFAULT 0 CHECK (spent_micro >= 0),
  stamp TEXT
);

-- Background grants (N63, M5-G1a and M5-G1b): `runs_in = 'background'` is used only by background work, and a chat
-- never uses one; every grant made before today is `all`. `expires_at_ms`: null for every grant but a background one.
ALTER TABLE permission_grants ADD COLUMN runs_in TEXT NOT NULL DEFAULT 'all' CHECK (runs_in IN ('all', 'background'));
ALTER TABLE permission_grants ADD COLUMN expires_at_ms INTEGER;

-- Background actions (N65, N67): the stored origin stays `routine` (a new origin needs a rebuild); `proactive_epoch` marks
-- a background row and the epoch it was made under, `finding_id` its finding, `prior_absent_json` the orders that lacked
-- the tag at request (Undo after send, M5-V), and `reverses` the action a reversal undoes (route 191): one each.
ALTER TABLE outbox_actions ADD COLUMN proactive_epoch INTEGER;
ALTER TABLE outbox_actions ADD COLUMN finding_id TEXT;
ALTER TABLE outbox_actions ADD COLUMN prior_absent_json TEXT;
ALTER TABLE outbox_actions ADD COLUMN reverses TEXT;
CREATE UNIQUE INDEX outbox_actions_reverses ON outbox_actions(reverses) WHERE reverses IS NOT NULL;

-- The pool (N58, M5-L): a background turn's own money ceiling (a run's $1), and the brand-local day its hold counts on.
ALTER TABLE usage_turns ADD COLUMN ceiling_micro INTEGER;
ALTER TABLE usage_turns ADD COLUMN pool_day TEXT;

-- A background run's chat is unattended, a stored fact (N70, M5-E2): read at every token mint and by the egress.
ALTER TABLE chats ADD COLUMN unattended INTEGER NOT NULL DEFAULT 0 CHECK (unattended IN (0, 1));
