-- A routine run's report in fixed words, written by the run's end for a routine whose turn answers with a structured
-- result (the store check: its answer is Today's cards, so its chat holds no report). Additive and nullable, so every
-- older row reads as before: a run that ended before this column has none, and is given its words when it is read.
-- Never a `chat_messages` row: the chat's positions belong to its Durable Object. Forward-only.
ALTER TABLE routine_slots ADD COLUMN report_text TEXT;
