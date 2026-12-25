-- The records its card named when a fix started (a JSON list). A later check of the same day rewrites the card, so only this
-- says whether what comes back was the fix's. NULL for a fix from before: nobody can say then. Forward only.
ALTER TABLE today_fixes ADD COLUMN records_json TEXT;
