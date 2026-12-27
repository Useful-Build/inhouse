-- Only terms that can carry over to another product from the same supplier.
CREATE TABLE supplier_supply (
  supplier TEXT NOT NULL,
  fact TEXT NOT NULL CHECK (fact IN ('delivery_days', 'min_order', 'pack_size')),
  value_json TEXT NOT NULL CHECK (json_valid(value_json) AND json_type(value_json) = 'integer' AND json_extract(value_json, '$') > 0),
  set_by TEXT NOT NULL REFERENCES members(id),
  set_at_ms INTEGER NOT NULL,
  PRIMARY KEY (supplier, fact));
