Patches for docs/superpowers/research/2026-12-13-opt-ui.md, made against origin/develop at e8e9e410. Apply from the repo
root with `git apply <file>`.

- 00-stress-harness.patch: client/ui/stress (the stress harness and its CDP drivers). Research tooling, not for the app.
- 01-store-slices.patch: app.state as per-slice signals (finding 1). Full UI suite: same result as develop.
- 02-textchannel-row-memo.patch: message rows reused when nothing about them changed (finding 2). Full UI suite: same
  result as develop (01 and 02 were tested together).
- 03-lazy-action-bar.patch: measurement prototype only (finding 4). It breaks 79 MessageItem/ReactionRow/TextChannel
  tests that open the bar without a hover, and the delete confirm and keyboard cases are not handled.
