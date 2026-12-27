## Summary

<!-- What changed and why, in a few lines. Link the plan or issue. -->

## Lane

<!-- 1 Low, 2 Normal, 3 Sensitive or 4 Wasim's OK, per REVIEW.md on main (the gate check reports 3 and 4). For Lane 4, list each
item and quote Wasim's yes. For ledger items, name the entry on the tracking issue's Gate ledger.
For Lanes 2 to 4, name each reviewer's model and effort. -->

## Changed existing checks

<!-- Every spec, baseline, property test, lint rule, workflow or ruleset this PR changes, each with the reason.
pr-gates flags them. Write "None" if there are none. -->

- None

## Screenshots

<!-- For a UI change: before and after, light and dark, at desktop width (1440x900). Phone is frozen (decision 0031).
Changed visual baselines show in the diff; say why each one moved. Delete this section for a change with no UI. -->

## Verification

<!-- What automated checks you ran and what they showed. -->

Check on production: <!-- the exact steps that show this change on house after the release, or "not visible" and why. The release's live QA runs them (VERIFY.md §5). -->

## Commit trailers

Every commit ends with a paragraph that holds only trailers, one of them `Verified:`, saying how it was checked.
No other text goes in that paragraph, or git won't read it as trailers and `pr-gates` fails. For example:

```
fix(app): keep the draft when a chat is renamed

Verified: chats-manage.spec.ts; tsc, lint
Co-Authored-By: Name <email>
```
