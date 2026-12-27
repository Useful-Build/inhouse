-- What the reorder pace is divided by: the days a variant could sell. `stock_out_days` holds each brand-local day a store
-- check saw it with nothing to sell, and `created_ms` when Shopify says it was made (null until its stock is read again,
-- and for a deleted one). Additive and forward-only.
-- `day_key` is the two together, since retention deletes by a key of one column.
CREATE TABLE stock_out_days (
  day_key TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL,
  local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  read_at_ms INTEGER NOT NULL);
ALTER TABLE stock_levels ADD COLUMN created_ms INTEGER;
