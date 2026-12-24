-- What each model cost within a turn, as JSON `{ "<model>": micro }` that sums to `settled_micro`, written with the
-- settle: a helper or a side call runs on another model than the turn's own. NULL on a turn settled before this column,
-- and on one that spent nothing: it is all the turn's own `model`. Additive and forward only.
ALTER TABLE usage_turns ADD COLUMN model_micro_json TEXT CHECK (model_micro_json IS NULL OR json_valid(model_micro_json));
