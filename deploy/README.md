# Running Pulse on the internet

The production setup for `pulsechat.co.za`. The design and the reasons behind it are in
`docs/superpowers/specs/2026-10-09-deploy-design.md`; this file is the how-to.

## 1. What runs where

One small Ubuntu server, three containers (Docker Compose, all on host networking, all running as the
`pulse` user):

| Container | Does | Listens |
|---|---|---|
| `caddy` | HTTPS certificates (Let's Encrypt) and routing by name | 80, 443 (public) |
| `pulse-server` | REST API, gateway, SQLite | 127.0.0.1:7890 only |
| `livekit` | voice | 7880 (signalling, firewalled; reached through Caddy), 7881/tcp, 7882/udp, 3478/udp (public) |

- `https://pulsechat.co.za` → Caddy → pulse-server. `/livekit/webhook` is answered with 404 by Caddy; LiveKit
  posts there over loopback. The public link-embed page (`/embed/<provider>/<id>`) goes through like the rest; compose
  sets `PULSE_PUBLIC_URL=https://${PULSE_DOMAIN}` for it (without it the page answers 404).
- `wss://voice.pulsechat.co.za` → Caddy → LiveKit signalling. Audio goes straight to LiveKit over UDP.
- pulse-server calls LiveKit's server API over loopback (`http://127.0.0.1:7880`, the `pulse` key in `LIVEKIT_KEYS`):
  removing signed-out or refused participants, server mute, checking who is connected after a restart, and closing a
  deleted channel's voice and stream rooms (`DeleteRoom`, #109). A key from `LIVEKIT_KEYS` has every grant. If you
  ever swap in a scoped key, give it `roomCreate` (DeleteRoom), `roomAdmin` and `roomList`, or deleting a channel logs
  `couldn't close LiveKit room` and its call stays connected until people leave.
- Firewall allow-list: `80/tcp 443/tcp 7881/tcp 7882/udp 3478/udp 41641/udp` (41641 = Tailscale). SSH only
  over Tailscale.

On the server everything lives in `/srv/pulse`:

```
compose.yml  Caddyfile  livekit.yaml  backup.sh  .env (600: settings + secrets, incl. PULSE_TOTP_KEY)
data/pulse.db                         the database
data/media/                           uploaded images and sounds (emoji, avatars, banners, quote images, soundboard)
data/updates/                         app installers, latest.json and the downloadable model (section 7)
caddy/                                certificates and Caddy state
```

## 2. Accounts

All on your **personal** email, never a work one (losing a work laptop or job must not lock you out):
GitHub, Oracle Cloud (or xneelo), Cloudflare (DNS + R2), Tailscale, UptimeRobot.

## 3. Your machine

1. Tailscale: `sudo pacman -S tailscale && sudo systemctl enable --now tailscaled && sudo tailscale up`
   (log in with the personal account). MagicDNS is on by default, so the server is just `pulse`.
2. Tools for backups: `sudo pacman -S age sqlite`.
3. `just`, `ssh`, `scp`, `curl` and `dig` are all the other commands use, plus, for `just deploy` (it checks the
   image's build provenance here first, section 7): `sudo pacman -S github-cli jq` and `gh auth login` once (any
   GitHub account works; it only reads public attestations). `git` and `sha256sum` come with the system.

## 4. A new server

1. Create a VM running **Ubuntu 24.04** with a public IPv4 address.
   - Oracle: shape `VM.Standard.A1.Flex` in Johannesburg; make the network with the VCN wizard
     ("Create VCN with Internet Connectivity") and put the VM in its public subnet.
   - xneelo Cloud: the smallest instance is plenty.
2. Cloud firewall: allow inbound from `0.0.0.0/0` on TCP 80, 443, 7881 and UDP 7882, 3478, 41641 (plus TCP 22
   for now). Oracle: VCN → public subnet → Default Security List → Add Ingress Rules. xneelo: security groups.
3. From the repo: `just provision ubuntu@<public-ip> <path to the VM's ssh key>`. It installs Docker, automatic
   security updates, the firewall (Oracle's built-in iptables rules included), the UDP buffer sysctl
   LiveKit wants (`/etc/sysctl.d/60-pulse-udp.conf`), the `pulse` user, `/srv/pulse` with fresh LiveKit and
   2FA (`PULSE_TOTP_KEY`) secrets, the nightly backup timer, and Tailscale.
4. When it prints a Tailscale login URL, open it and approve the machine.
5. Check: `ssh ubuntu@pulse hostname` prints `pulse`.
6. **Turn off key expiry for the server**: Tailscale admin console → Machines → `pulse` → ⋯ → *Disable key
   expiry*. Tailscale keys expire after 180 days by default; once public SSH is closed, an expired key
   would lock you out (the only way back in is the cloud provider's serial console).
7. `just close-public-ssh` closes port 22 on the server itself; then delete the TCP 22 rule from the cloud
   firewall too. From now on the server is only reachable for SSH over Tailscale. (The saved firewall rules also
   hold Tailscale's own `ts-*` chains; Tailscale recreates those when it starts, so that's harmless.)

## 5. DNS (Cloudflare)

Two A records, both **DNS only (grey cloud)**: `@` → the public IP, `voice` → the public IP.
The orange-cloud proxy can't carry voice; never turn it on for these.

## 6. First deploy

1. Make the image public, once: GitHub → your profile → Packages → `pulse-server` → Package settings →
   Change visibility → Public.
2. `ssh -t pulse@pulse 'TERM=xterm-256color nano /srv/pulse/.env'` → set `ACME_EMAIL` (your personal address)
   and `LIVEKIT_NODE_IP` (the VM's public IPv4, the one the A records point at; `dig +short voice.pulsechat.co.za`).
   LiveKit advertises that address to clients; it does not look it up (no STUN at start-up). Clients are only
   ever given LiveKit's own TURN (`turn:<that IP>:3478`) as an ICE server, never a third-party STUN server.
   `just deploy` checks the value on the server before it copies anything, and stops if it is missing or not a
   public IPv4 (private, loopback, link-local and CGNAT/Tailscale ranges are refused): `/srv/pulse` is then
   left exactly as it was. Existing servers need this line added once before the first deploy that has it.
   IPv6: the node IP only rewrites IPv4 candidates. If the VM has a global IPv6 address, LiveKit also offers it
   to clients as-is (it did before this setting too). `ip -6 addr show scope global` on the server shows
   whether there is one. If there is, the cloud firewall must allow the same ports over IPv6, or clients just
   fall back to IPv4.
3. `just deploy` → ends with `healthy: <tag> (commit …, sha256:…, provenance …)`. Caddy fetches the certificates on
   the first request.
4. `just smoke` → every line `ok`.
   Once, and after firewall changes: a call through the TURN relay, the path for people whose network blocks
   direct UDP. Start a client with `PULSE_VOICE_RELAY_ONLY=1` (Windows: `set PULSE_VOICE_RELAY_ONLY=1` then run
   Pulse from that prompt), join a call with someone, and check you hear each other. Its log says
   `voice: relay only`. Only UDP 3478 has to be open for this: the relay and LiveKit talk on the server itself.
5. `just invite-prod` → a code for the first account.

`PULSE_TOTP_KEY` (64 hex characters) is already in `.env`; `just deploy` refuses to go on without it. Copy it
somewhere offline now, next to the backup key (section 8 step 3).

### First deploy after the two-factor push

Servers set up before two-factor have no `PULSE_TOTP_KEY` in `.env`, and `just deploy` stops until it's there.
Either:

- re-run `just provision ubuntu@pulse` (preferred: setup.sh is safe to re-run; it only fills `PULSE_TOTP_KEY` when
  it's missing or empty and never replaces one), or
- add it by hand: `ssh pulse@pulse`, then
  `printf '\nPULSE_TOTP_KEY=%s\n' "$(openssl rand -hex 32)" >> /srv/pulse/.env` (the leading newline keeps it off the
  last line; the file stays mode 600).

Then copy the value somewhere offline (`grep ^PULSE_TOTP_KEY /srv/pulse/.env`) and `just deploy`. Do it before
anyone turns 2FA on: the key can't be changed afterwards without locking those users out.

### Lost key

With any 2FA user in the database, a wrong or missing `PULSE_TOTP_KEY` makes the server refuse to start (the log
says `PULSE_TOTP_KEY …`; compose keeps restarting it and `just deploy` fails at its health check). A key that is
set but not 64 hex characters stops every command, `reset-2fa` included: fix the format first.

- Put the original key back in `/srv/pulse/.env` (your offline copy), then `just deploy`.
- If it is truly lost: set a new one (`openssl rand -hex 32`), run `just reset-2fa <username>` for every user who
  had 2FA (it works with the server down), then `just deploy`. They sign in with their password and set 2FA up again.

### Two-factor reset

Someone lost their phone and their recovery codes: `just reset-2fa <username>`. It turns their 2FA off (drops the
stored secret, recovery codes and any pending sign-in; existing sessions stay). They then sign in with just their
password and can set 2FA up again in settings. It runs in a one-off server container over SSH, so it works with the
server stopped.

### Password reset and signing someone out

Someone forgot their password: `just reset-password <username>`. It asks for the new password twice (not echoed) and
sends it over SSH on standard input, never in a command line. It sets the password and signs the account out
everywhere (2FA stays as it was). `just revoke-sessions <username>` only signs the account out everywhere, for a lost
or stolen device. Both run in a one-off server container, so they work with the server stopped or running. A running
server isn't told: the next request from a signed-out device fails and it can't reconnect, but a real-time connection
or call that is already open stays up until it drops. To close those at once, restart the server:
`ssh pulse@pulse 'cd /srv/pulse && docker compose restart pulse-server'`.

### Invite failures

`just invite-failures` shows who keeps trying invite codes that don't work (#485), from the failure log of the last 30
days (`--days N` for another span, `--raw` for each failed lookup): each address, and account when signed in, with its
failures by kind, first and last seen, whether its lookups are blocked right now, the codes it tried cut to 4
characters, and its last user agent. Unknown codes and traps (guessing, scripts) come first; expired, used-up and
revoked codes after them (usually a friend with an old link who needs a new invite). Read-only.

### GIFs (optional)

The GIF picker (#58) searches GIPHY from each signed-in app; the server only hands its key to signed-in apps (GIPHY's
terms forbid proxying its API or media) and keeps favourites. Get a key at developers.giphy.com, then put it in
`/srv/pulse/.env` as `GIPHY_API_KEY` (and optionally `GIPHY_RATING`: `g`, `pg`, `pg-13` (the default) or `r`), and
`just deploy`. Without a key GIFs are off; the picker says "GIFs aren't set up on this server yet".

### Steam achievements (optional)

Linking Steam accounts (#379) works with no setup (it uses `PULSE_PUBLIC_URL`, which compose sets). Live achievements
need a Steam Web API key: get one at steamcommunity.com/dev/apikey, put it in `/srv/pulse/.env` as
`PULSE_STEAM_API_KEY`, and `just deploy`. Without it Settings says achievements need the server owner to add a key.
Each server's owner then picks its Achievements channel in Server settings (none by default). The server makes at
most 50,000 Steam calls a day.

### Deadlock (optional)

Deadlock cards, ranks and squad stats (#390) come from deadlock-api.com (free, unofficial) for anyone who linked Steam;
they need no setup. Without a key the server keeps to deadlock-api's keyless limits (about 8 match-history reads an
hour, server-wide), so post-match cards come slower when many people play. A key raises that to about 240: put it in
`/srv/pulse/.env` as `PULSE_DEADLOCK_API_KEY` and `just deploy`. Each server's owner picks its Deadlock channel in
Server settings (none by default). If deadlock-api goes away, the server logs it once and the Deadlock bits hide until
it's back.

### Plans' weather

A plan's forecast (#387) comes from Open-Meteo (no key). Plans are local, so a plan's place is looked up only in the
home country, `PULSE_PLANS_COUNTRY` in `/srv/pulse/.env` (a two-letter ISO 3166 code; `ZA` when unset), and only a place
whose name matches is taken; otherwise there is no forecast, so free text like "someone's house" never gets some other
town's weather (#451). Change it and `just deploy`; places already looked up keep their answer for up to 30 days.

## 7. Deploying and rolling back

- Every push to `main` that passes CI builds `ghcr.io/greghofmeyr/pulse-server:<7-char commit>` and `:latest`
  (`.github/workflows/release-server.yml`, about ten minutes).
- `just deploy` runs `latest`; `just deploy <sha7>` runs a specific build. Each deploy first checks the image's build
  provenance on this machine (below; a mistyped sha or an unattested image stops here, before anything is copied or
  ssh'd), then takes a backup, pulls exactly the verified digest, pins it (below), restarts in a few seconds, and prints
  the commit that's now live. Right after a merge, `latest` is still the previous build until the image workflow
  finishes (about ten minutes): check the printed commit. Clients reconnect on their own and voice keeps going.
- **No 502s during the restart (#272).** For the second or so the server isn't listening, Caddy holds each request
  (API calls, the gateway's reconnect) and dials again every 250 ms for up to 15 s (`lb_try_duration` in the
  Caddyfile) instead of answering 502: clients see a short pause, not an error. `deploy.sh` reloads a running Caddy
  with the copied Caddyfile before it restarts the server, so a change there already applies to that restart. Check
  it after a deploy: `docker compose logs --since 5m caddy | grep -c 'connection refused'` should be 0: a request held
  and then served logs nothing, and only one still refused after 15 s logs an error.
- One-time, for the deploy that first adds `0006_livekit_grants`: deploy while nobody's in a call, or expect
  them to rejoin once. Calls connected before it carry no grant id, so the next time LiveKit fully reconnects one
  (a network change or a long drop, not a quick resume), or a token fetched just before the deploy is used, the
  server removes that participant. The app shows the call as disconnected and does not rejoin by itself (it never
  does after being removed); clicking the channel again joins normally.
- **Build provenance.** `release-server.yml` signs a GitHub artifact attestation (SLSA build provenance, via
  Sigstore) for the multi-arch image it pushes (the index digest `imagetools create` reports), and for each
  architecture's build. Before deploying, `just deploy <tag>` runs `deploy/verify-image.sh`, which resolves the tag to
  its index digest straight from the registry (nothing is pulled; a tag that names a single image rather than an index
  is refused) and runs
  `gh attestation verify oci://ghcr.io/greghofmeyr/pulse-server@<digest> --repo GregHofmeyr/pulse-app
  --cert-identity-regex '^https://github\.com/GregHofmeyr/pulse-app/\.github/workflows/release-server\.yml@refs/heads/main$'
  --source-ref refs/heads/main --deny-self-hosted-runners`: built by this repo's release-server.yml, run from `main`,
  on a GitHub-hosted runner. (Not `--signer-workflow`: gh matches that against the workflow on any branch.) For a
  `<sha7>` tag it also checks that every platform image is labelled with that commit. The certificate records the commit
  the run started on, which after a quick second push can be newer than the one it built, so the label is the
  commit check. Every manifest and config it reads is hashed against the digest it was fetched by first. Anything else
  stops the deploy with `REFUSED: …` before the server is contacted. `just verify-image <tag>` runs the same check
  alone (it prints the verified digest). Tools: section 3.
- Images are pinned by digest, so what runs is exactly what was verified, even if a tag moves. `just deploy` passes
  the verified digest to the server (`deploy.sh <tag> sha256:…`), which pulls `pulse-server@sha256:…` (never the
  tag), tags it locally as `<tag>` and as its own `<commit>` (so an image that `latest` moved off isn't left untagged
  for `docker image prune`; the newest 3 stay for rollbacks), and writes `PULSE_IMAGE=…:<tag>@sha256:…` into
  `/srv/pulse/.env` (`PULSE_TAG` stays, for humans; an old `.env` without `PULSE_IMAGE` just gets the line appended). It
  prints `pinned: …`, and the final line reads `healthy: <tag> (commit …, sha256:…, the digest the deploying machine
  passed …)`. That is all the server can say: it has no `gh`, so provenance is checked by `just deploy` /
  `just deploy-branch` on your machine before they pass the digest. LiveKit and Caddy are pinned in `compose.yml`.
- **Images without provenance.** Everything built before attestations were added has none, so `just deploy <old sha7>`
  refuses it. When the commit is from before provenance (`git` checks: it doesn't contain the commit that added the
  attest step to `release-server.yml`, found from history, so a squash merge is fine; run `git fetch` first), the
  refusal says how to roll back to it on purpose: `CONFIRM=<sha7> just deploy-unverified <sha7>`. It takes only a
  7-character commit (never `latest`), refuses without `CONFIRM` naming that same commit, prints a loud warning, skips
  the provenance check and lets the server pull the tag and pin whatever digest it resolves to (the old behaviour,
  `deploy.sh <sha7> --unverified`); the `healthy:` line then says `UNVERIFIED`. A newer commit that fails the check
  gets no such hint: that is exactly what the check is for (did its release-server run fail at the attest step?).
  Only the last commit of each push to `main` has an image: list them with
  `curl -s "https://ghcr.io/v2/greghofmeyr/pulse-server/tags/list" -H "Authorization: Bearer $(curl -s 'https://ghcr.io/token?scope=repository:greghofmeyr/pulse-server:pull' | jq -r .token)" | jq -r '.tags[]'`.
- First deploy after provenance was added: wait for the first `release-server` run after that merge to finish (its
  summary lists the attestations). That build is the first attested one: `just deploy` (or `just deploy <its sha7>`)
  then verifies. Until it has finished, `latest` is still an unattested build and `just deploy` refuses it (with no
  bypass hint: `latest` is a moving tag); wait.
- Releases run one at a time (the workflow's concurrency group). When pushes to `main` land back to back, GitHub keeps
  only the newest waiting run, so a middle commit can end up with no image at all: deploy the newer one.
- Build inputs are pinned too. When bumping the Rust version, change it in three places together: `rust-toolchain.toml`
  (CI, the Windows release and local builds), the `rust:<version>-bookworm@sha256:…` line in `server.Dockerfile`, and
  the version quoted under "Pinned build inputs" in `SECURITY.md`.
  Dependabot opens PRs for each (rust-toolchain, docker); the digest is the multi-arch index digest. The Tauri CLI is
  an exact devDependency of `client/ui` (`@tauri-apps/cli` in its `package.json`, on the `tauri` crate's minor version):
  the Windows release runs that one, so bump the two together. GitHub Actions are
  pinned to commit SHAs with a `# vX.Y.Z` comment, and `ci.yml` checks the LLVM apt key against its published fingerprint.
- Node and pnpm are pinned to exact versions (`node-version` / `version` of the setup actions) in `ci.yml` and
  `release-windows.yml`; pnpm's is also the `packageManager` field of `client/ui/package.json`. Dependabot doesn't bump
  those: to bump, take the newest release of the same major (`https://nodejs.org/dist/index.json`,
  `npm view pnpm@<major> version`), change it in both workflows (and `packageManager` for pnpm), and let CI run.
- Bumping LiveKit or Caddy: Dependabot opens a PR for new tags (`.github/dependabot.yml`). To do it by hand,
  take the digest of the multi-arch **index**, not of one platform: `docker manifest inspect <image>:<tag> -v`, or
  `HEAD /v2/<repo>/manifests/<tag>` on the registry with the OCI index and manifest-list `Accept` headers and read
  `Docker-Content-Digest`. Check that the index lists `linux/arm64` (the server is ARM64). Then update
  `compose.yml` (CI and `just deploy-check` read the Caddy image from it), run `just deploy-check`, `just deploy`.
- LiveKit lives in two places that move together: `deploy/compose.yml` (production) and the root
  `docker-compose.yml` (dev and `just voice-it`; same `image:` line, so the tests run what ships). Dependabot bumps
  both in one PR. `deploy-selftest.sh` (CI and `just deploy-check`) fails if the two image lines differ.
- Order for a release: deploy the server first, then publish the app update (below). Clients older than the
  server's minimum see "plz update :)", which now installs the update by itself once it's published.
- Building a branch: running `release-server` by hand (workflow dispatch) on a branch other than `main` tags
  only `:<sha7>`. `:latest` moves only on a `main` build (after CI passes on `main`, or a manual run on `main`).
  Deploy a branch build as `just deploy-branch <sha7>`: `just deploy` only accepts builds run from `main`.
  `deploy-branch` checks the same attestation but lets the run come from any branch, prints which one, and takes only a
  `<sha7>` (never `latest`). A bare `just deploy` pulls `:latest`, which is `main`. Merge that branch before anything
  else lands on `main`, or the next deploy of `main` drops it.
- Roll back: `just deploy <previous sha7>` (`CONFIRM=<sha7> just deploy-unverified <sha7>` for a build from before
  provenance, see above). If a database migration went wrong, also `just restore <backup>`
  (section 8) with the backup the deploy made.
- A deploy that ran a new migration can't be rolled back by image alone: an older image refuses to start
  against a database migrated past what it knows (e.g. `0004_message_nonce`). Roll back with
  `just restore <the backup that deploy made>` and then `just deploy <previous sha7>`, or, if that build is from
  before provenance (its `just deploy` refusal says so), `CONFIRM=<previous sha7> just deploy-unverified <previous sha7>`.
- Undoing a migration's schema change is never enough on its own, even for one that only adds an index (the
  "Rollback = drop the index" notes in `0037_inbox_reads_message.sql` and `0039_message_child_indexes.sql` leave
  this out; applied migration files can't be edited, sqlx records their checksums). The server runs its migrations
  with sqlx's default `ignore_missing = false` (`server/src/db.rs`), so an older image refuses to start while
  `_sqlx_migrations` holds a version it doesn't know, whatever the schema. Either restore the backup the deploy made (above), or undo
  the change and delete its row in one go, with the server stopped:
  ```sh
  sqlite3 data/pulse.db "BEGIN; DROP INDEX messages_reply_to; DROP INDEX thread_reads_root;
                         DELETE FROM _sqlx_migrations WHERE version = 39; COMMIT;"
  ```
  (the example undoes `0039`; roll back newest first, one migration at a time).
  - `0090_drop_dead_columns.sql` says "Rollback = restore the pre-deploy backup (or leave it: an older server never
    names either column)". The "leave it" half is wrong: row 90 blocks an older image. Restore the deploy's backup, or
    put both columns back as 0001 had them and delete the row, in one transaction, server stopped, before 89:
    `ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'dnd'));
    ALTER TABLE user_badges ADD COLUMN first_earner INTEGER NOT NULL DEFAULT 0; DELETE FROM _sqlx_migrations WHERE
    version = 90;` (re-adding them lets a later deploy run 0090 again).
  - `0089_dm_pin_order.sql` says "Rollback = leave it (older servers ignore it)": they ignore the column, but row 89
    still blocks them. `ALTER TABLE dm_placements DROP COLUMN pin_position; DELETE FROM _sqlx_migrations WHERE
    version = 89;` in one transaction, server stopped, after 90, before 88. (Pinned conversations lose their own
    order and go back to newest first.)
  - `0088_attachment_display.sql` adds one nullable column: `ALTER TABLE attachments DROP COLUMN display_size; DELETE
    FROM _sqlx_migrations WHERE version = 88;` in one transaction, server stopped, before 87. Images sent meanwhile
    show their full-size original again; their display copies stay in R2 as `attachments/<key>.display` (harmless, a
    few hundred KB each) until removed by hand, since the older server no longer knows to delete them with the file.
  - `0087_card_stats.sql` adds one nullable column: `ALTER TABLE users DROP COLUMN card_stats; DELETE FROM
    _sqlx_migrations WHERE version = 87;` in one transaction, server stopped, before 86. (The saved choice of card
    stats is lost; every card shows all its stats again.)
  - `0086_revoke_departed_makers_invites.sql` says "Rollback = nothing to undo": it's a one-off data fix, so there's
    no schema to undo, but its row still blocks an older image. Delete row 86 with the server stopped (the invites it
    revoked stay revoked; they were already refused on accept), or restore the deploy's backup.
  - `0085_speaking_ring.sql` (no note) adds two nullable columns: `ALTER TABLE users DROP COLUMN ring_color;
    ALTER TABLE users DROP COLUMN ring_style; DELETE FROM _sqlx_migrations WHERE version = 85;` in one transaction,
    server stopped, after 86.
- **Rehearse new migrations before deploying them.** Fetch a fresh backup and decrypt it on your machine, apply the
  new `server/migrations/*.sql` files to the copy with foreign keys off (as `server/src/db.rs` runs them; table
  rebuilds have a guard that fails with them on), check it, then delete the copy:
  ```sh
  ssh pulse@pulse 'bash /srv/pulse/backup.sh latest'               # → daily/pulse-<stamp>.db.age
  ssh pulse@pulse 'bash /srv/pulse/backup.sh fetch daily/pulse-<stamp>.db.age' > copy.db.age
  age -d -i ~/.config/pulse/backup-age.key -o copy.db copy.db.age
  sqlite3 copy.db "PRAGMA foreign_keys=OFF; BEGIN; $(cat server/migrations/00NN_*.sql) COMMIT;"
  sqlite3 copy.db 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
  rm copy.db copy.db.age
  ```
  `backup.sh` with no argument means `run` and takes a new backup.
- After a deploy: `just smoke`, `just clips-check`, `just logs`, and check the migration number
  (`SELECT max(version) FROM _sqlx_migrations`) and `PRAGMA integrity_check` on the live database (read-only).
- `just logs` (or `just logs caddy` / `just logs livekit`) follows the live logs.
- **Logs from before a deploy.** Recreating the containers drops their logs, so `deploy.sh` first writes pulse-server's
  and Caddy's (`docker compose logs --no-color --timestamps`) to `/srv/pulse/logs/<UTC time>.log.gz`, keeping the
  newest 10 dumps. Read one with `ssh pulse@pulse 'zcat /srv/pulse/logs/<name>.log.gz' | less`. Failing to save them
  only warns; the deploy goes on.
- After changing `livekit.yaml`: `just deploy`, then `ssh pulse@pulse 'cd /srv/pulse && docker compose restart livekit'`.
  (A changed `LIVEKIT_NODE_IP` needs no restart: `just deploy` recreates LiveKit with it.)
  The codec list needs a LiveKit restart to apply; `just deploy` copies the file but does not restart LiveKit.

### Releasing an app update

Pulse updates itself (#82): on launch it asks the signed-in server for `/updates/latest.json` (with the session token;
the route answers 401 without one) and, when that names a newer version, shows "Updating Pulse…", installs the signed
installer quietly and reopens. While it runs it checks again after each login and every 30 minutes and offers
"Restart to update" in the title bar, or installs by itself once Pulse is left alone (never during a call, a game or
anything full screen). `/updates/version` answers without a session (the version only), so a signed-out app can say an
update is waiting. The files live in `/srv/pulse/data/updates` (the
container's `/data/updates`, outside the media backups).

1. In `client/ui/src/patchNotes.ts`, move the current notes to `previousPatchNotes` (they stay in the dialog, collapsed,
   #235). Then `just bump-version 0.2.N` (the one version, `[workspace.package]` in `Cargo.toml`, plus `patchNotes`'s),
   give `patchNotes` a new `id`, date and notes; merge to `main`.
2. `just deploy` (the server first: the route has to exist before any app asks). Raise `MIN_CLIENT_VERSION`
   (`server/src/gateway/socket.rs`: the oldest client protocol the gateway accepts, 5 since 0.2.20) only when the
   release truly needs it, and then publish (step 4) right away:
   forced clients sit on the "plz update :)" screen re-checking every minute until the update is there.
3. Build Windows: push the tag `v0.2.N` (or `gh workflow run release-windows.yml` on `main`) and wait for green. CI
   signs the installer with the updater key (`TAURI_SIGNING_PRIVATE_KEY` and `_PASSWORD` repo secrets); the
   `pulse-windows-installer` artifact carries `Pulse_0.2.N_x64-setup.exe` and its `.sig`.
4. `just publish-update <run-id>` (`gh run list -w release-windows` shows the id). It refuses, before uploading
   anything, a run that isn't a green release-windows (pushed tag or dispatch) whose commit is on `origin/main` (a `v*`
   tag must point at that commit; it runs `git fetch origin`), a signature that doesn't verify against
   the public key in `tauri.conf.json` (needs `minisign`) or that binds another version than the installer's, or none
   (the app has `requireSignedVersion` on, #232), a version that isn't newer than the one served, a served
   `latest.json` it can't read (#233), and a server whose route isn't live. Then it uploads the installer, writes
   `latest.json` last, keeps that installer and the one before it, checks the server's copy and the route, and prints
   `published 0.2.N`.
5. Rolling back = publishing a higher version with the fix: the updater never downgrades. The previous installer stays
   in `/srv/pulse/data/updates` for anyone who needs it by hand.

### Publishing the downloadable models

"Strong (low delay)" noise suppression (#77) runs DeepFilterNet3's low-delay model (36 MB), which isn't in the installer:
the app downloads it the first time someone picks it, from `/models/DeepFilterNet3_ll_onnx.tar.gz` (sign-in only, like
`/updates`; the server serves that one exact name from `/srv/pulse/data/updates/models`, nothing else) and checks its
SHA-256 against the hash pinned in `client/src-tauri/src/models.rs` before using it. Until it's there, Strong runs.

- `just publish-models`, once, after the first `just deploy` that has the route (it refuses while the route answers
  anything but 401 without a session). It takes the file from the libDF checkout the client builds against (found with
  `cargo metadata`), checks its hash against the app's pin, uploads it to `.incoming/`, checks the server's copy and only
  then moves it into place. With `PUBLISH_MODELS_TOKEN=<a session token>` it also downloads it through the route and
  checks the hash. Re-running it is safe.
- Do it before (or with) the app release that offers "Strong (low delay)": until then, picking it says "the server
  doesn't have it yet" and Strong carries on.
- Only again when the libDF rev or the pinned hash changes (both in the client); the old file is replaced in place.

The updater key: the public half is `plugins.updater.pubkey` in `client/src-tauri/tauri.conf.json`; the private half and
its password are the two repo secrets plus one password-manager copy. Lost = no new update can be signed for installed
apps (make a new key, ship a build with the new public key, everyone installs that one by hand once). Without the
secrets `release-windows` fails at the build: there are no unsigned releases. People who are signed out update after
they log in.

### Patching and reboots

Unattended upgrades install security updates but never reboot (`Automatic-Reboot "false"`). Reboot the VM
now and then (for kernel and libc fixes), ideally while nobody is in a call; containers come back on their own.
Docker and Tailscale come from vendor repositories that unattended upgrades don't cover, so run
`apt-get update && apt-get upgrade` on the host yourself every so often.

## 8. Backups

Nightly at about 03:00 (and before every deploy): a consistent snapshot of the database and a tarball of the
uploaded media (`data/media`, e.g. custom emoji; skipped until something has been uploaded), each encrypted with
**age** for your key and uploaded to **Cloudflare R2**. 14 daily and 8 weekly copies of each are kept. Deploys back up too: everything from the last eight days is kept (the bucket lock, step 8), and older days keep their newest copy of each. The server can
encrypt but never decrypt. A plaintext copy never stays on the server, even if a step fails.

**`PULSE_TOTP_KEY` is not in the backups.** The database holds the 2FA secrets only encrypted with it, so keep a
copy of the key with the age key (NordPass). See "Lost key" in section 6 for what happens without it.

Setup, once:

1. Cloudflare → R2 → create the bucket `pulse-backups`.
2. R2 → Manage API tokens → Create: permission **Object Read & Write**, only for `pulse-backups`. Note the
   Access Key ID, the Secret Access Key and your account ID.
3. On your machine: `mkdir -p ~/.config/pulse && age-keygen -o ~/.config/pulse/backup-age.key`.
   **Copy the whole file into NordPass now** and check it syncs to a second device. Without it the backups
   can't be opened. The line `# public key: age1…` is the public half.
4. `ssh -t pulse@pulse 'TERM=xterm-256color nano /srv/pulse/.env'` → fill `AGE_RECIPIENT` (the `age1…` key), `R2_ACCOUNT_ID`,
   `R2_BUCKET=pulse-backups`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
5. `just backup-now` → `backed up pulse-<time>.db.age`.
6. `just restore-drill` → downloads the latest, decrypts it here, checks it: `integrity ok: N users, M messages`.
   Do this now and then; an untested backup is a hope. `RCLONE_CONFIG_R2_NO_HEAD` in `backup.sh` drops
   rclone's post-upload check, so the drill is the integrity check of what reached R2.
7. A backup that silently stops is the failure nobody notices. healthchecks.io (free) → New check: period 1 day,
   grace 2 hours, alert by email. Put its ping URL in `.env` as `BACKUP_PING_URL=https://hc-ping.com/<uuid>`.
   Each good backup pings it, a failed one pings `<url>/fail` (an alert at once); no ping for a day also alerts.
   Then `just backup-now` and check the check turns green.
8. Lock the backups (#350), so someone who takes over the server can't delete them: the server's token can delete
   (it prunes old backups), and a bucket lock is the one thing it can't undo. R2 → `pulse-backups` → Settings →
   Bucket lock rules → Add rule, twice:
   - prefix `daily/`, retention **7 days** (by age);
   - prefix `weekly/`, retention **30 days** (by age).

   R2 then refuses to delete or overwrite an object younger than that, from any token. Both stay under the prune
   ages in `backup.sh` (14 days for `daily/`, 56 for `weekly/`), and `backup.sh` thins a day's extra deploy backups
   only once they are eight days old, so pruning keeps working. **Never set a lock longer than those:** a refused
   delete fails the whole nightly backup (the healthchecks.io check from step 7 alerts on it). Then
   `just backup-now`: it must still say `backed up …`. A takeover can still stop new backups, but the last week of
   dailies and the last month of weeklies survive it.

Only one backup runs at a time: a deploy's backup waits (up to 10 minutes) for a nightly one to finish. Files a
killed backup left behind (power loss mid-run) are removed by the next one, plaintext snapshots included.

Restoring for real: `just restore daily/pulse-<time>.db.age`. The restored database needs the `PULSE_TOTP_KEY` it was
written under (same server: already in `.env`; new server: section 12, or section 13 if the old one died; otherwise
see "Lost key"). The server stops for
a few seconds; the old database is kept next to it as `data/pulse.db.pre-restore-<time>`.

Restoring the media (the database restore doesn't touch it; do this after a lost or rebuilt server, or to roll
emoji back): `just restore-media-drill` downloads the newest media backup, decrypts it here and lists it
(`archive ok: N media files`; it also refuses an archive with paths outside `media/`). Then
`just restore-media daily/pulse-media-<time>.tgz.age` unpacks it over `data/media` (the server keeps running): files in the backup come back, newer uploads it doesn't have stay. The newest name is also
`ssh pulse@pulse /srv/pulse/backup.sh latest-media`, which (like `latest`) says so and exits non-zero if there are none.
Files restored without matching database rows (e.g. rolling emoji back past a database restore) are never removed by
the row-driven hourly cleanup: delete those under `data/media` by hand, or restore the database from the same time.
Backups of a media directory that changes mid-archive (an upload during the backup) only warn; the database backup
and the rest of the media are kept.

## 9. Clips storage (clips and files in chat)

Clips (the clips channels) and files sent in chat (#57: images, videos, audio and other files in text channels, voice
channels' chats, DMs and groups) keep their bytes in one Cloudflare R2 bucket of their own, apart from the backups
bucket: the client uploads straight to R2 with a short-lived signed URL (big temporary sends in signed parts), and
players and downloads fetch from R2 the same way. The server never handles the bytes. Objects are kept apart by
prefix: clip videos, `attachments/` (message files, kept until their message is deleted) and `temp/` (big temporary
sends, deleted after their 1 or 7 days). A server sweep every ten minutes deletes expired temporary files, the files
of deleted messages and uploads that were never sent (after 24 hours).

**Clips and chat files are not backed up, by design:** R2 is the durable copy. The nightly job copies the database rows
(which say what each clip and file is) and the clip thumbnails (small files on the server's disk, backed up with the
media like emoji), but never the videos or files. Lose the bucket and the rows would point at nothing, so don't delete
it.

Without the three `CLIPS_R2_*` settings the server runs fine and answers "Clips storage isn't set up on this server."
for clip uploads and "File storage isn't set up on this server." for files. They are all or nothing: `deploy.sh` (and
`just deploy`, before copying anything) refuses a half-filled set and names the empty ones.

Setup, once, in the Cloudflare dashboard and on the server:

1. R2 → create a bucket for clips (a different one from `pulse-backups`). No public access, no custom domain.
2. R2 → Manage API tokens → Create: permission **Object Read & Write**, only for that bucket. Note the Access Key ID
   and the Secret Access Key. The account ID is the `R2_ACCOUNT_ID` already in `.env`: it is one account, a separate
   bucket and a separate token, so a leaked clips token can't touch the backups.
3. `ssh -t pulse@pulse 'TERM=xterm-256color nano /srv/pulse/.env'` → fill `CLIPS_R2_BUCKET`, `CLIPS_R2_ACCESS_KEY_ID`,
   `CLIPS_R2_SECRET_ACCESS_KEY`. The endpoint is `https://<account-id>.r2.cloudflarestorage.com`, built by
   `compose.yml` from `R2_ACCOUNT_ID`.
4. `just deploy`, then `just clips-check`: it checks that R2 refuses a body longer than the signed length (for a
   whole object, and for a part of a multipart upload, which it starts and aborts under `temp/`), then writes, reads
   and deletes one small object with the live settings, and says which step failed if one does.

5. Two R2 lifecycle rules on that bucket, as a backstop to the sweep (#298; set on the live bucket).
   R2 → the bucket → Settings → Object lifecycle rules: delete objects with the prefix `temp/` 8 days after upload
   (the longest temporary send is 7 days), and abort incomplete multipart uploads after 2 days (a crash between
   starting a big upload and recording it would otherwise leave one open).

`just storage` shows what the bucket holds by kind (sent message files, sent temporary files, uploads not sent yet,
clips) and what's on the server's disk (clip thumbnails, sounds, emoji, profile pictures and banners, quote pictures,
link preview thumbnails, badge art), with R2's estimated monthly cost, then the ten people holding the most sent files
(kept files and live temporary sends, counts and size; #291: a report only, nothing is capped). `just clips-storage` shows how many clips each server holds,
their size and the estimated monthly cost (R2's free tier taken into account).

**No CORS rule is needed on the bucket.** Uploads come from the Tauri client's Rust core (not a browser origin), and
playback is a plain `<video src>` element, which makes a no-cors request.

## 10. Uptime monitor

UptimeRobot (free) → New monitor → type **Keyword**, URL `https://pulsechat.co.za/health`, keyword `ok`,
interval 5 minutes, alert by email. Pause and resume it once to see the emails arrive.

## 11. Lost, stolen or returned laptop

Nothing lives only on the laptop: the code is on GitHub, images on GHCR, server secrets on the server, server
access through your Tailscale identity, and the backup key in NordPass.

- **New machine:** install Tailscale (section 3), clone the repo, restore `~/.config/pulse/backup-age.key`
  from NordPass. Everything above works again.
- **Stolen:** Tailscale admin console (works from a phone) → Machines → remove the laptop. It loses all
  access to the server at once. If you're worried, also delete and re-create the R2 token (section 8 step 2)
  and update `.env`.

## 12. Moving to another host

1. Section 4 on the new VM. Tailscale names it `pulse-1`, since `pulse` is taken; use `ubuntu@pulse-1` until the
   old one is gone.
2. `just backup-now` on the old server.
3. Deploy to the new one and restore onto it, pointing the recipes at it:
   copy `PULSE_TOTP_KEY` from the old `.env` or your offline copy into the new one (replacing the one setup.sh
   generated; it must travel with the database, see "Lost key"), then
   `just --set prod pulse@<new-name> deploy`, then
   `PULSE_PROD=pulse@<new-name> just restore <that backup>`.
4. Switch the two Cloudflare A records to the new IP (they take effect within minutes). The new server's
   `.env` has its own `LIVEKIT_NODE_IP`, set in section 6.
5. Delete the old VM and remove it from Tailscale, then rename the new machine to `pulse` (admin console →
   Machines → ⋯ → Edit machine name) so `pulse@pulse` and the recipes reach it again.

## 13. The server died

Section 12 needs the old server running. When it's gone (the VM deleted, the disk lost, the account closed), rebuild
from the backups in R2 and the password manager. Have NordPass open: the backup age key, `PULSE_TOTP_KEY` and the full
`.env` are all in it.

1. **Tailscale first:** admin console → Machines → remove the dead `pulse`. Otherwise the new VM is named `pulse-1`
   and `pulse@pulse` (and every recipe) reaches nothing.
2. Section 4 on a new VM (`just provision`, approve it in Tailscale, disable key expiry, close public SSH). Check
   `ssh ubuntu@pulse hostname` prints `pulse`.
3. Refill `/srv/pulse/.env` (`just edit-env`). setup.sh made it from `env.example`; set each line from where the table
   says. Names only here; the values live in NordPass and on the new VM.

   | Variable | Where it comes from |
   | --- | --- |
   | `PULSE_DOMAIN`, `PULSE_TAG`, `GIPHY_RATING` | `env.example` defaults; keep them |
   | `PULSE_UID`, `PULSE_GID`, `LIVEKIT_SECRET` | setup.sh generated them; keep them |
   | `PULSE_IMAGE` | leave blank; `just deploy` writes it |
   | `PULSE_TOTP_KEY` | NordPass: **replace** the one setup.sh generated (it must match the database, "Lost key") |
   | `ACME_EMAIL` | your personal address |
   | `LIVEKIT_NODE_IP` | the new VM's public IPv4 (section 6 step 2) |
   | `AGE_RECIPIENT` | the `# public key: age1…` line of the backup key in NordPass |
   | `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | NordPass (or a new backups token, section 8 step 2) |
   | `BACKUP_PING_URL` | NordPass / healthchecks.io (optional) |
   | `CLIPS_R2_BUCKET`, `CLIPS_R2_ACCESS_KEY_ID`, `CLIPS_R2_SECRET_ACCESS_KEY` | NordPass (or a new clips token, section 9 step 2) |
   | `PULSE_LAUNCH_DATE`, `PULSE_INVITE_DECOY`, `PULSE_PLANS_COUNTRY` | NordPass copy of the old `.env` (empty is the default) |
   | `GIPHY_API_KEY`, `PULSE_STEAM_API_KEY`, `PULSE_DEADLOCK_API_KEY` | NordPass (optional; or new keys from each site, section 6) |

   The R2 values have to be in before step 5: the restore fetches the backups through the server.
4. DNS: point both Cloudflare A records (`@`, `voice`) at the new IP, still grey cloud (section 5).
5. **Write down the newest backup names now**, before anything runs on the new server:
   `ssh pulse@pulse /srv/pulse/backup.sh latest` and `ssh pulse@pulse /srv/pulse/backup.sh latest-media`. Once the
   server is up, a second deploy or the 03:00 timer backs up its new, empty database, and that becomes the newest.
   `just restore-drill <db name>` checks the database backup here (`integrity ok: N users, …`).
6. `just deploy` → `healthy: …` (on an empty database). Then restore the names from step 5:
   `just restore daily/pulse-<time>.db.age`, then `just restore-media-drill <media name>` and
   `just restore-media daily/pulse-media-<time>.tgz.age`. Clips and chat files need nothing: they live in their own
   bucket (section 9).
7. Re-publish what the app downloads, since the updates directory was on the dead disk:
   `just publish-update <run-id>` with the newest green release-windows run (`gh run list -w release-windows`). CI
   keeps its artifact for about 90 days; once it has expired, rebuild from the release tag
   (`gh workflow run release-windows.yml --ref v0.2.N`) and publish that run. Then `just publish-models`.
8. Checks: `curl -s https://pulsechat.co.za/health` says `ok`, `just smoke` (every line `ok`), `just clips-check`, sign
   in with the app and join a call, then `just backup-now` followed by `just restore-drill`, so the new server's own
   backups are proven too. The uptime monitor (section 10) turns green by itself.

Rehearse steps 2-8 on a throwaway VM now and then (pointing the recipes at it as in section 12, and skipping DNS):
the first time through this shouldn't be the real one.
