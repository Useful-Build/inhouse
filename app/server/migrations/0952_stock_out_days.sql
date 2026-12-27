-- What the reorder pace is divided by: the days a variant could sell. `stock_out_days` holds each brand-local day a store
-- check saw it with nothing to sell, and `created_ms` when Shopify says it was made (null until its stock is read again,
-- and for a deleted one). Additive and forward-only.
CREATE TABLE stock_out_days (
  variant_id TEXT NOT NULL,
  local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  PRIMARY KEY (variant_id, local_date));
ALTER TABLE stock_levels ADD COLUMN created_ms INTEGER;
