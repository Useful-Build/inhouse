-- Today build 2, PR 3 (plan section 2, "Compute and storage"): the store's figures. `today_figure_days` holds one row per
-- brand-local day (`g:tz` when it was read: a row of another zone is ignored and read again), its sales and refunds in the
-- shop currency's minor unit. A NULL sum means that figure wasn't read for the day (never 0: a zero comes only from a
-- complete read); each sum and its count are NULL together. `today_summaries` holds the summary Today serves, one per
-- local date the check computed it (newest wins, served up to 7 days). Both are derived from the store and read back by
-- the `today-figures` task; neither names a person. Forward-only.
CREATE TABLE today_figure_days (
  local_date TEXT PRIMARY KEY CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  tz TEXT NOT NULL,
  currency TEXT CHECK (currency IS NULL OR currency GLOB '[A-Z][A-Z][A-Z]'),
  sales_minor INTEGER,
  sales_orders INTEGER CHECK (sales_orders IS NULL OR sales_orders >= 0),
  refunds_minor INTEGER,
  refunds_count INTEGER CHECK (refunds_count IS NULL OR refunds_count >= 0),
  read_at_ms INTEGER NOT NULL,
  CHECK ((sales_minor IS NULL) = (sales_orders IS NULL)),
  CHECK ((refunds_minor IS NULL) = (refunds_count IS NULL)));
CREATE TABLE today_summaries (
  local_date TEXT PRIMARY KEY CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  as_of_ms INTEGER NOT NULL,
  summary_json TEXT NOT NULL);
