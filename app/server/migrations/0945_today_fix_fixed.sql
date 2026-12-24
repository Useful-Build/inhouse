-- When a fix was first finished: everything it proposed went through and none of it only waits (an order held, stock a
-- purchase order has on the way). Written once, so what its task changes later, which moves `outcome` and `line` on, never
-- takes it out of Results. NULL: never finished. Rows from before get their close where they still read as done; one whose
-- outcome had already moved on stays NULL, since nobody can say then whether it closed as done. Forward only.
ALTER TABLE today_fixes ADD COLUMN fixed_at_ms INTEGER;
UPDATE today_fixes SET fixed_at_ms = closed_at_ms
 WHERE outcome = 'done' AND line NOT LIKE '%on hold, not shipped.%'
   AND NOT EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = today_fixes.chat_id AND a.operation = 'purchase_order.create'
     AND a.state = 'sent' AND a.final_at_ms <= today_fixes.closed_at_ms);
