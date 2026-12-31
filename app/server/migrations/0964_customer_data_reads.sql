-- The access log of customer details: one row each time the agent read a customer's name and email from the brand's
-- store (Shopify's protected customer data rules ask for the log). Ids only: who asked, in which task and turn, the
-- read, and Shopify's own id of the customer. Never a name, an email, an argument or an answer.
-- A task with a row here read customer details, so its traces carry no content and it saves no memory and sends no
-- Slack post (server/db/customer-reads.ts). No foreign key: the log outlives the task it names.
-- Additive. Forward only.
CREATE TABLE customer_data_reads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms INTEGER NOT NULL,
  member_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  req_id TEXT,
  tool TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 200),
  -- Digits, as a privacy request names a customer. NULL once a redact request for that customer, or for the whole
  -- shop, is closed: the row stays as the record that a read happened.
  customer_id TEXT CHECK (customer_id IS NULL OR (length(customer_id) BETWEEN 1 AND 32 AND customer_id NOT GLOB '*[^0-9]*'))
) STRICT;
-- By chat and time: "did this task read any" for every sink, and "which of its files came after the first read" for
-- the Library's list.
CREATE INDEX customer_data_reads_chat ON customer_data_reads(chat_id, at_ms);
CREATE INDEX customer_data_reads_customer ON customer_data_reads(customer_id) WHERE customer_id IS NOT NULL;
