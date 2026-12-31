-- What a team routine does, in one plain sentence for a person: the Routines page and the chat's card show it, never the
-- instruction (that is written for the agent). NULL: none written yet, so they show the name and schedule alone.
-- Additive. Forward only.
ALTER TABLE routines ADD COLUMN description TEXT;
