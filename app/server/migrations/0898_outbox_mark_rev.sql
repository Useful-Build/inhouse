-- Stage 2 S-40 hardening (PR #915 round 1, GPT H2): pin the mark "members can approve" on the card it covers.
-- `outbox_actions.mark_rev`: for a connected tool's write (`mcp.tool.call`), the revision of the brand setting
-- `t:mcp_member_approve` when the row was made, if the mark named the row's tool then, else 0 (pinned, not covered:
-- a setting's rev starts at 1, so 0 never matches); null for every other operation. A member's Approve (the answer)
-- and a member's send (the claim) pass under the mark only while the mark still names the tool at that same revision
-- (permissions/members-approve.ts), so a card made before the mark, or under a mark written since, is never a member's
-- to approve; such a card goes to the admins.
-- The trigger pins it at every insert that gives no value, whichever code path inserts the row, so no card made during a
-- deploy is left without it. An insert that names the column keeps its value: the backup's restore puts each row back
-- exactly as it was (ops/backup/restore.ts), never re-pinned to the target's mark. Every row already stored is pinned to
-- the mark as it is now, which is what covered it until now.
-- Forward only.
ALTER TABLE outbox_actions ADD COLUMN mark_rev INTEGER;
CREATE TRIGGER outbox_actions_pin_mark AFTER INSERT ON outbox_actions
  WHEN NEW.operation = 'mcp.tool.call' AND NEW.mark_rev IS NULL
BEGIN
  UPDATE outbox_actions SET mark_rev = COALESCE((SELECT s.rev FROM settings s WHERE s.owner = 'brand' AND s.key = 't:mcp_member_approve'
    AND s.value_json = '"' || NEW.account_id || '"'), 0) WHERE id = NEW.id;
END;
UPDATE outbox_actions SET mark_rev = COALESCE((SELECT s.rev FROM settings s WHERE s.owner = 'brand' AND s.key = 't:mcp_member_approve'
  AND s.value_json = '"' || outbox_actions.account_id || '"'), 0) WHERE operation = 'mcp.tool.call';
