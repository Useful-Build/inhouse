-- Connect from chat: a question can be a connect card. `connect_json` holds what `connect_propose` proposed, as the
-- server checked it (shared/contract/questions.ts `ConnectProposalSchema`): a catalog key, or an https address and its
-- ASCII host. NULL for every other question, so the rows already stored read as they did. No credential, no fetched
-- data: the browser checks the address only after an Admin's click.
-- Additive. Forward only.
ALTER TABLE questions ADD COLUMN connect_json TEXT CHECK (connect_json IS NULL OR json_valid(connect_json));
