# Night of 2026-12-13: what's here to review

Everything from the night run, in reading order. Nothing here is merged; each design ends with its open questions.

## Two draft PRs (CI green)

- **#865 UI perf**: one signal per state slice, unchanged message rows reused. Typing event 31 → 0.55 ms of script at
  600 messages (4x CPU throttle: 299 → 2.5 ms); a reaction 35 → 2.4 ms. A store-wide change: wants a Windows smoke
  test before merging.
- **#866 Server perf**: inbox thread count driven from the roots (~75 → 7.7 ms per call), read-state mentions in one
  pass, builds search scoped first. One core: Ready p50 156 → 78 ms, reconnect herd 11.8 → 2.0 s. Note the 32-core send
  latency caveat in the PR.

## Designs (`specs/`)

1. [Follow-ups decision sheet](specs/2026-12-13-followups-decision-sheet.md): ~15 parked issues with a recommended
   answer each; "approve all" makes most of them one night's build. Also lists issues that are already done.
2. [Roles & permissions](specs/2026-12-13-roles-permissions-design.md) (#79, #199): today's access table, an
   "Everyone" role that keeps today's powers, @role pings.
3. [Gateway resume](specs/2026-12-13-gateway-resume-design.md) (#575): measured Ready sizes; recommends step 0
   (measure) and zstd Ready before resume.
4. [Builds v2](specs/2026-12-13-builds-v2-design.md) (#624–626): tags, version history, per-game note templates.
5. [Streams roadmap](specs/2026-12-13-streams-roadmap-design.md): every streaming issue mapped; next push = #64 + #65 +
   #66; camera sketch (#68).

## Optimisation reports (`research/`)

- [Server under load](research/2026-12-13-opt-server.md), with [patches](research/2026-12-13-opt-server-patches/) and
  the [load scripts](research/2026-12-13-opt-server-scripts/) to rerun it.
- [UI runtime](research/2026-12-13-opt-ui.md), with [patches](research/2026-12-13-opt-ui-patches/) (00 = the stress
  harness).
- [Client core](research/2026-12-13-opt-core.md), with [patches](research/2026-12-13-opt-core-patches/): the core is
  lean; stream CPU/RAM is WebView2's. Includes Windows sampler steps to confirm.

## Small things found along the way

- #793, #354 and #85 look done in code (#793's Rejoin hint is ab426962): close them?
- Any member can rename a server or change its icon/banner, though protocol comments say "owner only": pick a side.
- None of the designs' "later" items has an issue yet; they get filed once the designs are approved.
