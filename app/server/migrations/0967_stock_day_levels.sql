-- What the line on Today's low stock card is drawn from: the units of a variant there were on each brand-local day, as the
-- day's newest store check read them. `stock_levels` keeps only the newest read, so a day can't be told from it later.
-- By shop, so a brand pointed at another store never draws the old one's stock. Counts of products, nobody's data.
-- `day_key` is shop, variant and day together, since retention deletes by a key of one column. Additive and forward-only.
CREATE TABLE stock_day_levels (
  day_key TEXT PRIMARY KEY,
  shop TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  available INTEGER NOT NULL,
  read_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX stock_day_levels_variant ON stock_day_levels(shop, variant_id, local_date);
