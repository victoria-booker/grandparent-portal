# Production readiness remediation and verification evidence

**Date:** 2026-12-19
**Responds to:** [production-readiness-review.md](./production-readiness-review.md) (verdict: Changes Required)
**Branch:** `feature/coolify-deployment`, based on the review commit `5715233`
**Status:** Submitted for independent re-review. **Not approved. Do not merge or deploy.**

Owner decisions GP-OD-01 to GP-OD-06 are recorded in the review's
[Owner Decision Record](./production-readiness-review.md#owner-decision-record).

## Commits

Each commit is self-contained, so the reviewed deployment overlay and each correction can be compared separately.

| Commit | Content |
| --- | --- |
| `3f568ea` | Test-only: the schema test's table list predated `photo_comments` (#7), so it already failed on `main`. The server test helper built paths with `URL.pathname`, which breaks on Windows. |
| `e952618` | The deployment overlay **exactly as reviewed** (Dockerfile, `/health`, `BOOKERS_PUBLIC_URL`, `backup.mjs`, guide). |
| `f547996` | PR-M-01 and PR-M-04 |
| `0d09869` | PR-M-02 (GP-OD-03) |
| `28f1942` | PR-M-03 |
| `15310d8` | PR-M-05 (GP-OD-02), clean shutdown, GP-OD-01/06 documentation, CI workflow |
| `cbc0eee`, `5468206`, `b7836e3` | CI workflow fixes (annotations, persistence-check name, refusal-check ordering, totals) |

## Corrections

### PR-M-01: Picture-frame settings are saved but ignored by the tablet

The problem was larger than the review found. Besides the tablet ignoring the settings, **saves never persisted**: the Admin page sent `activate_after`, `time_per_photo` and `photo_source`, while the repository read `activateAfter`, `timePerPhoto` and `photoSource`. Each save therefore rewrote the old values, and the response put them back on screen. `/api/settings` also left out the frame field that the settings bundle builds.

- **Server** ([settings-controller.mjs](../server/controllers/settings-controller.mjs), [settings-repo.mjs](../server/db/settings-repo.mjs)): settings are validated as follows, and invalid input gets a 400 response with nothing changed. Each tablet receives its own member's settings in `/api/settings`. An unknown member returns 404.
  - Idle delay: integer, 30–3600 s.
  - Time per photo: integer, 3–60 s.
  - Photo source: `all` or `special`.
  - Transition: `crossfade`, `slide` or `none`.
- **Tablet** ([Home.vue](../src/Home.vue), [home.css](../src/home.css)):
  - The idle delay and rotation interval come from the settings. A change takes effect without waiting for the next idle cycle.
  - "Special Memories only" shows Special Delivery photos. It falls back to all photos until one exists, so the frame is never empty.
  - The transition is applied with a `data-transition` attribute. Slide falls back to the existing fade under `prefers-reduced-motion`.
- **Admin** ([Admin.vue](../src/Admin.vue)): a rejected or failed save shows an error, and the saved values are reloaded, so the screen never shows settings that weren't saved.

### PR-M-02: Missing public push contact is accepted (GP-OD-03)

- [start.mjs](../server/start.mjs) refuses to start without a valid `BOOKERS_PUBLIC_URL` whenever it listens beyond loopback. That is always the case in the image (`BOOKERS_HOST=0.0.0.0`), and also on Render. A malformed `BOOKERS_PUBLIC_URL`, or a `BOOKERS_PUSH_SUBJECT` that isn't a `mailto:` address or an `https:` URL, is rejected everywhere ([public-url.mjs](../server/public-url.mjs)).
- Without a contact (local development only), [mailbox-push.mjs](../server/services/mailbox-push.mjs) is turned off outright. The push endpoints answer 503 "Delivery alerts are not set up on this server", and `notify()` sends nothing. The VAPID `sub` claim is now always present when push is on.
- The guide sentence the review flagged as wrong now matches this behaviour.

### PR-M-03: Login throttling groups all users behind the reverse proxy

- [client-address.mjs](../server/client-address.mjs): with `BOOKERS_CLIENT_IP_HEADER` set (`cf-connecting-ip` for this deployment), the limiter keys on the visitor's address from that header. The header is used only when the connection's peer is a loopback or private-network address (Coolify's proxy) and the value is a valid IP. A directly connected client therefore cannot pick its own identity, and arbitrary forwarded headers are never trusted.
- Startup logs a warning if the setting is missing while listening beyond loopback. The guide lists it as required and advises keeping ports 80/443 closed so all traffic arrives through the tunnel.
- **Deliberately not added:** a per-account limit, which would let any single client lock the administrator out by name. For context, pairing codes are 48 random bits valid for 15 minutes, setup codes are 144 bits, and passwords are 12–128 characters hashed with scrypt.

### PR-M-04: Two administrator write routes lack CSRF request checks

- `POST /api/admin/members` and `POST /api/admin/members/:id/frame` now require `X-Bookers-Upload: 1` and an `application/json` body, the same check as the adjacent `POST /api/admin/settings`. A cross-origin page can't send either without a CORS preflight, which this server never grants. The Admin page sends the header.
- Audit of the other admin writes in the same controller with no header check: `DELETE /api/admin/members/:id` and `POST`/`DELETE /api/admin/trip-cover`. `DELETE`, and a `POST` with an `image/*` type, are not CORS simple requests, so they already require a preflight. Left unchanged.

### PR-M-05: Restore commands can target the wrong volume or delete before validation (GP-OD-02)

- The guide no longer assumes `<UUID>-data`. The volume and image are read from the running container's `/data` mount, and the guide says to stop if no volume is mounted there.
- [server/verify-backup.mjs](../server/verify-backup.mjs) (shipped in the image) checks a bundle without changing it:
  - Only `photos.sqlite` (with an optional `-wal`/`-shm`) and `media/` may be at the top level.
  - The database must pass its integrity check, and the check covers committed data in a `-wal`.
  - The portal tables must be present.
  - Every referenced video (`media/<id>`) and Special Delivery file (`media/mailbox/...`) must exist.
- [scripts/coolify-restore.sh](../scripts/coolify-restore.sh) changes nothing until all of these checks pass:
  - The volume already exists, so a typo cannot create an empty volume.
  - The image is present.
  - No running container uses the volume.
  - The archive passes the verifier.

  Then it:
  1. saves the current contents to `gp-pre-restore-<time>.tgz` and checks that archive;
  2. copies the bundle in beside the old data and swaps it, so nothing is removed before the new copy is in place;
  3. sets ownership to uid 1000;
  4. verifies the restored volume.

  The same script restores the saved archive to roll back.
- **Related:** the server now closes SQLite on SIGTERM/SIGINT. Before this, Node exited on Docker's stop signal without closing the database, which could leave `-wal`/`-shm` files in `/data`.

### Accepted and deferred items

- **PR-L-01, deferred (GP-OD-04):** Render and its deploy workflow remain. The guide orders retirement after the Coolify deployment, the restore and owner testing.
- **PR-L-02, accepted (GP-OD-01, GP-OD-06):** the guide's settings table sets one replica. A "Known limitations" section and the upload guide state that an interrupted upload must be retried.
- **GP-OD-05, deferred:** offline loading after a tablet restart is listed as a known limitation.

## Verification evidence

### Backup archive (GP-OD-02)

The downloaded backup `grandparent-portal-backup.tar.gz` was checked on a temporary copy, which was deleted afterwards. The original was not modified.

- **SHA-256:** `72326e5086892663bb17850ea350b570ce3b66d4b73cdb4d3a48db07c8ecfa94`
- **Layout:** `./photos.sqlite` and `./media/` at the archive root. No `-wal`/`-shm` files.
- **`node server/verify-backup.mjs`:** `✓ Backup is complete and readable`, with these counts:
  - 3 family members
  - 4 photos, 0 videos
  - 7 mailbox messages and 7 attachments (all 7 attachment files present)
  - 3 comments
  - 15 migrations applied (current schema, including `photo_comments`)
- **Newest record:** 2026-12-17T05:23Z. The archive was downloaded 2026-12-18 20:56. Changes made after the download are not in it, so take a fresh snapshot at cutover.

### Local runs (Windows 11, Node 24.24.0, Chrome 159)

Node was a checksum-verified portable copy in a temporary folder. Docker is not available on this machine.

| Check | Result |
| --- | --- |
| `npm run build` (vue-tsc + Vite) | Pass |
| `npm test` (now `test/api` + `test/db`) | 154 tests: 152 pass, 0 fail, 2 skipped (FFmpeg conversion: no FFmpeg here; SIGTERM shutdown: needs POSIX signals). Both run in CI. |
| New tests run against the **pre-fix** code (fixes set aside, rebuilt) | `test/api/settings.test.mjs`: 6 of 7 fail. The passing one, adding a member with the header, was already valid. `test/e2e/frame-settings.test.mjs`: 4 of 4 fail. With the fixes: 11 of 11 pass. |
| Browser tests most affected by the changes (`idle`, `manage`, `pairing`, `frame-settings`) | 35 of 35 pass |
| Full browser suite (`npm run test:e2e`) | 53 pass, 2 suites fail. The failures are the same on the **unmodified review commit** on this machine: `admin-share` builds a path with `URL.pathname` (`ENOENT C:\C:\…%20…`); `profile-photo` and `travels` time out the same way. They are existing Windows-only test problems; Linux CI is the authoritative run. |

### Continuous integration (Linux, Docker)

[`.github/workflows/verify.yml`](../.github/workflows/verify.yml) runs on pushes to `feature/**` and `review/**` and on pull requests. It deploys nothing.

Run [50527091775](https://github.com/victoria-booker/grandparent-portal/actions/runs/50527091775) on commit `b7836e3` (code identical to this document's commit; only documentation changed after it). Ubuntu, Node 24, FFmpeg and Google Chrome installed. Test totals are published as annotations on the run.

| Job / step | Result |
| --- | --- |
| Type-check and build | Pass |
| API and repository tests (`npm test`) | **154 of 154 pass**, including the FFmpeg MOV→H.264/AAC conversion and SIGTERM clean-shutdown tests that were skipped locally |
| Browser tests (`npm run test:e2e`) | 75 tests: 73 pass, 1 fail, 1 cancelled. All new Photo Frame tests pass. The two failures are existing test problems on `main`, in files this branch does not change (see below). |
| Docker image builds | Pass |
| Container refuses to start without `BOOKERS_PUBLIC_URL` (GP-OD-03) | Pass |
| Starts with a named volume at `/data`; Docker health check reports healthy; `/health` returns `{"status":"ok"}`; `/api/photos` returns 401 without a session | Pass |
| Runs as uid 1000; FFprobe present; FFmpeg has the `libx264` and `aac` encoders | Pass |
| Data survives replacing the container: an admin invite created in one container is present in the next | Pass |
| Restore refuses while the application is running, for a mistyped volume (and creates no stray volume), and for a backup missing a referenced video. The volume's checksum is unchanged and no pre-restore archive is written | Pass |
| Restore rehearsal: the script restores a fixture backup, saves and reads back the pre-restore archive, and verifies the volume; the restarted container is healthy and serves the restored data with the previous data replaced | Pass |

**Existing browser-test failures (not caused by this branch):**

- `test/e2e/profile-photo.test.mjs` clicks a "Call Z profile photo" button and expects the text "Shown above Call Z on every family tablet." Neither exists in the current Admin page, which says "Profile Picture" and "Photo above Call Z button…", so the test predates later UI changes. It fails the same way on the unmodified review commit on Windows. Its single subtest is reported as cancelled.
- `test/e2e/mailbox.test.mjs` expects a "Save photo" button. `SavePhotoButton.vue` shows that button only when the browser supports Web Share, and otherwise "Open photo to save". Headless Chrome on Linux has no Web Share, so the assertion depends on the platform. It passes on Windows.
- `git diff 5715233 -- src/SavePhotoButton.vue src/MailboxLetter.vue test/e2e/mailbox.test.mjs test/e2e/profile-photo.test.mjs` is empty. Both are left for a separate fix rather than widening this change.

Earlier runs on this branch failed on problems in the new workflow itself, each fixed in its own commit: the persistence check used an admin name `invite.mjs` rejects, and the refusal check took its checksum before the clean shutdown checkpointed the database.

## Not verified

- The live Coolify application, its actual volume name and mount, Coolify's own health check, and the Cloudflare tunnel path. The restore was rehearsed in CI against a Docker volume, not on the Coolify server.
- A restore of the real backup into Coolify. Before cutover, rehearse it there with a copy of the archive, following the guide.
- Real Web Push delivery to Apple/Google push services, and real WhatsApp/YCloud sending.
- Physical tablets: the frame timings, transitions and Special Memories source were tested in headless Chrome only.
- Whether Coolify's proxy connects from a private address as expected. If it doesn't, the visitor header is ignored and limits fall back to the per-connection behaviour. Check once after deployment: from two networks, one client's failed sign-ins must not block the other.

## Owner actions before merge and cutover

1. **Before merging:** set `BOOKERS_PUBLIC_URL` on the Render service to its own public address. Without it, the new version refuses to start on Render, and Render keeps serving the previous one.
2. In Coolify, set `BOOKERS_PUBLIC_URL=https://gp-portal.bboperators.com` and `BOOKERS_CLIENT_IP_HEADER=cf-connecting-ip`, keep a single replica, and follow [deployment-coolify.md](./deployment-coolify.md).
3. Rehearse the restore on the Coolify server with a copy of the backup, then restore the fresh cutover snapshot.
4. Retire Render only after deployment, restore and owner testing succeed (GP-OD-04).
