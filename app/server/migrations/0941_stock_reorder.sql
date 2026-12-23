-- What the low stock card is worked out from. `product_supply` holds what a person said about buying a variant, one row
-- a fact (so each has its own who and when) and none for a fact nobody gave: Shopify's own word on the supplier and the
-- cost stays in `stock_levels`, and a person's beats it when both are there.
-- `stock_sales_days` holds the units ordered on one closed brand-local day (`g:tz` when it was read: a row of another
-- zone is ignored and read again) as `{ variant id: units }`; no row means the day wasn't read, `{}` that nothing sold.
-- `stock_levels` is the newest read of a variant that sold; `gone` marks one deleted or archived in Shopify since, which
-- keeps nothing else. Shopify's facts are read again by the `stock-reads` task beside each store check. Forward-only.
CREATE TABLE product_supply (
  variant_id TEXT NOT NULL,
  fact TEXT NOT NULL CHECK (fact IN ('supplier', 'delivery_days', 'min_order', 'pack_size', 'unit_cost')),
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  set_by TEXT NOT NULL REFERENCES members(id),
  set_at_ms INTEGER NOT NULL,
  PRIMARY KEY (variant_id, fact));
CREATE TABLE stock_sales_days (
  local_date TEXT PRIMARY KEY CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  tz TEXT NOT NULL,
  units_json TEXT NOT NULL CHECK (json_valid(units_json)),
  read_at_ms INTEGER NOT NULL);
CREATE TABLE stock_levels (
  variant_id TEXT PRIMARY KEY,
  gone INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1)),
  sku TEXT,
  title TEXT NOT NULL,
  tracked INTEGER NOT NULL CHECK (tracked IN (0, 1)),
  available INTEGER NOT NULL,
  incoming INTEGER NOT NULL,
  vendor TEXT,
  unit_cost_minor INTEGER CHECK (unit_cost_minor IS NULL OR unit_cost_minor > 0),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  read_at_ms INTEGER NOT NULL);
