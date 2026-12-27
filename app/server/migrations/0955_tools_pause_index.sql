-- Route 70 reads the newest `tools.pause` line per connector from `audit_log` (`connector-accounts.ts` lastPauses). With
-- only the primary key, every Tools load and Today's card grouped the whole log as it grew. Action and target kind first,
-- then the target the lines group by and the id that orders them. Additive only.
CREATE INDEX audit_log_action_target ON audit_log (action, target_kind, target_id, id);
