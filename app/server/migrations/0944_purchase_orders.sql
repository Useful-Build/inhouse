-- The purchase orders the brand approved, each with its lines. `number` is the order's own (PO-7 is 7), one after the other.
-- `action_id` is the approval it was made from: unique, so one approval makes one order whatever is tried again.
-- An order is open until it's closed: its stock came in, or a person said it did, that the order wasn't sent or that it was
-- cancelled. While open its units count as on their way until `expected_on`.
-- `stock_before` and `stock_on` say what was in stock when the order was made (the newest read, and that read's local
-- day), so the units that came in since can be told from the stock and the sales read later. `older_in_json` is what the
-- older open orders of the same product already had in by then, as `{ order number: units }`. Forward-only.
CREATE TABLE purchase_orders (
  number INTEGER PRIMARY KEY CHECK (number > 0),
  action_id TEXT NOT NULL UNIQUE,
  supplier TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  expected_on TEXT NOT NULL CHECK (expected_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at_ms INTEGER NOT NULL,
  closed_why TEXT CHECK (closed_why IN ('arrived', 'not_sent', 'cancelled')),
  closed_by TEXT REFERENCES members(id),
  closed_at_ms INTEGER,
  CHECK ((closed_why IS NULL) = (closed_at_ms IS NULL) AND (closed_why IS NULL) = (closed_by IS NULL)));
CREATE TABLE purchase_order_lines (
  order_number INTEGER NOT NULL REFERENCES purchase_orders(number),
  variant_id TEXT NOT NULL,
  sku TEXT,
  title TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor > 0),
  stock_before INTEGER NOT NULL,
  stock_on TEXT NOT NULL CHECK (stock_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  older_in_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(older_in_json)),
  PRIMARY KEY (order_number, variant_id));
