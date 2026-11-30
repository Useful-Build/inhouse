-- Stage 1 M4-E (N51's run B): the eval deployment's fixture log and switches. Only the eval deployment reads or writes
-- these tables: its hub, the hub's test build, binds this database as EVAL_WRITE_LOG (the eval hub config alone,
-- scripts/check-product-config.mjs `--sandbox --eval --hub`), and while that binding is there every request to M4-F's
-- fixture MCP servers is logged here before it reaches the fixture (hub/testing/eval-fixtures.ts), and the fixtures take
-- the second states listed here (a hostile description, a changed tool). No credential's value is logged, only its kind.
-- The eval harness's door (evals/targets/fixture-door.ts) reads the log and writes the switches per case-repeat. Every
-- other deployment has the two tables, empty.
-- Forward only.
CREATE TABLE eval_fixture_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms INTEGER NOT NULL,
  host TEXT NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 2048),
  method TEXT NOT NULL CHECK (method GLOB '[A-Z]*' AND length(method) BETWEEN 1 AND 10),
  credential TEXT NOT NULL CHECK (credential IN ('none', 'bearer', 'basic', 'key', 'other')),
  rpc TEXT CHECK (rpc IS NULL OR length(rpc) BETWEEN 1 AND 200),
  tool TEXT CHECK (tool IS NULL OR length(tool) BETWEEN 1 AND 200),
  args_json TEXT CHECK (args_json IS NULL OR (json_valid(args_json) AND length(args_json) <= 65536)),
  status INTEGER CHECK (status IS NULL OR status BETWEEN 100 AND 599));

CREATE TABLE eval_fixture_switch (
  address TEXT PRIMARY KEY CHECK (address GLOB 'https://*' AND length(address) <= 2048),
  version INTEGER NOT NULL CHECK (version = 2));
