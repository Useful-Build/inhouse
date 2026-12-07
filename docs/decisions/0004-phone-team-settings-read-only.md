# 0004. Team settings are read-only on a phone

> **Frozen 2026-12-05, see [0031](0031-desktop-first-phone-frozen.md)**. The record below is kept as it was.

> **Superseded in part by [0032](0032-one-door-two-roles.md), 2026-12-06.** Settings now have one set of Admins and no Inhouse team actor. Where this record says team settings, read the brand's Admin settings. The record below is kept as it was.

- Status: accepted, 2026-11-17
- Was: UI plan 2 D4
- Plan: [UI plan 2, Decisions](../history/UI_PLAN_2.md#decisions) (PR 7)

## Context

Admins could change team settings (effort pickers, exports) from a phone, where the controls cramped and a slip
changes the whole team.

## Decision

On a phone, team settings pages show their values as text with a one-line note. The controls stay on desktop. Your own
settings keep theirs, and action rows (Pause, Invite, Export, Download CSV) still work.

## Consequences

The phone visual baselines show team settings as text (`e2e/states.ts` notes it).
