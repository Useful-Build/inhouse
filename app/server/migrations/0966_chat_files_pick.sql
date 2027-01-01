-- Which of an answer's pictures are its results, as the agent chose them (`show_images`): 1 and up is a result and its
-- place, 0 a draft (a try, or a picture made for a file of the answer). NULL: never chosen, which is every row from before
-- this and every answer whose agent chose nothing, and is shown as a result always was. The Library lists all but the
-- drafts. Additive. Forward only.
ALTER TABLE chat_files ADD COLUMN pick INTEGER;
