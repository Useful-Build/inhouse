# Declared test removals, one file per change.
#
# ci.yml's inventory job lists every test id (app/scripts/test-ids.mjs) at the base and at the head of a PR or
# merge-queue group, and fails when an id the base had is gone, unless a line this change ADDS in this folder names it.
# Lines already here are history: they never excuse a later removal.
#
# Add a file of your own, named after your branch (csl-runner-waits.txt), and never a line to someone else's file:
# two changes that each add a file can't conflict. Any name of your own will do: scripts/check-scratch-files.mjs refuses
# a few (one that starts or ends with "handoff" or "scratch"). Every file in this folder is read, whatever its name, and every line
# of it that isn't blank or a # comment is a declaration. That's why this file is all comments.
#
# One line per removal:
#   <project>|<file>[|<exact title>] -- <why it goes, and what covers its behaviour now>
# A file line only when the head has no test left in that file. A title ending in `*` is a stem, for one test whose title
# varies from run to run (it may excuse one id). A whole project can't be declared.
# The project is as the inventory names it: node, server, hub/node, runner/node, desktop, api, and so on. A rename is a
# removal plus an addition, so it needs its line too; the gate doesn't count the line as Lane 4 when the same file has the
# same test body under the new title (docs/ci.md, "Removed tests"). `node scripts/test-inventory.mjs removed` (its
# header) says how the compare reads these lines.
#
# The lines from before each change had its own file are in git history (app/test-removals.txt). A line added at that path
# still counts, but add yours here.
