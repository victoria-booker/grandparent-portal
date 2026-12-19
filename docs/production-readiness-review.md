# Production readiness review

**Review date:** 2026-12-19  
**Overall verdict:** **Changes Required**  
**Reviewed main commit:** `91aad7dbbccf9ff2e4d935046263ade8ca7c59a4`

## Executive summary

Victoria and Bobby, the portal is structured as a self-contained Vue frontend
and Node backend using the same origin. The production server owns the API,
SQLite database, authentication, and media handling; no runtime call to the
`agent-platform` Python service was found in the application code reviewed.
The proposed Docker image and `/data` volume are a reasonable deployment
shape, and the existing application has substantial API and browser test
coverage.

This is not yet a production approval. The deployment implementation is an
uncommitted local patch, not part of `main`. Static review also found that the
administrator-configured picture-frame options are not applied by the tablet
home screen, missing public push-contact configuration can silently disable
Web Push delivery, authentication throttling is keyed to the reverse proxy's
address, and two administrator write routes lack the request checks used by
other write routes. The documented restore commands still need validation
against the actual Coolify volume and the downloaded backup before any
production restore.

No application code, production data, backup, live WhatsApp provider, or
family notification endpoint was changed or contacted during this review.

## Review scope and provenance

Remote `origin/main` was fetched and confirmed at
`91aad7dbbccf9ff2e4d935046263ade8ca7c59a4`. That is also the checked-out
`main` commit.

The working tree additionally contained an uncommitted deployment patch, which
was reviewed as an overlay because it contains the standalone implementation.
It has no commit SHA and is **not part of the reviewed `main` commit**. The
overlay consists of changes to `docs/mailbox-video-upload.md`,
`server/controllers/travel-controller.mjs`, `server/services/mailbox-push.mjs`,
`server/start.mjs`, and `server/travel.mjs`, plus untracked `.dockerignore`,
`Dockerfile`, `docs/deployment-coolify.md`, `server/backup.mjs`,
`server/public-url.mjs`, and `test/api/deployment.test.mjs`. The separate
`docs/coolify-deployment-design.md` is a design note, not application code.
The review branch contains only this review document; it does not commit the
deployment overlay.

## Findings

### Medium

#### PR-M-01 — Picture-frame settings are saved but ignored by the tablet

**Evidence:** The Admin page exposes per-member activation delay, photo
interval, photo source, and transition settings in
[Admin.vue](../src/Admin.vue#L1700), and the backend persists them in
[settings-repo.mjs](../server/db/settings-repo.mjs#L104). The tablet settings
bundle includes frame settings, but [Home.vue](../src/Home.vue#L541) uses fixed
five-minute and eight-second timers. The home screen does not read the
returned frame settings or use the configured source/transition values.
`saveFrame` also swallows request errors in
[Admin.vue](../src/Admin.vue#L916).

**Reproduction:** In Admin, change a member's frame delay or photo interval
and save. The API persists the value, but that member's tablet still uses the
fixed constants in `Home.vue`. Changing photo source or transition likewise
does not affect the displayed frame.

**Impact:** These controls imply per-profile behavior that does not occur;
families cannot rely on the configured frame experience. A failed save can
also leave the edited value on screen without an error.

**Recommended correction:** Wire the tablet home screen to the member's
returned frame settings and surface save failures. Add a focused browser test
that changes settings and verifies the corresponding behavior.

#### PR-M-02 — Missing public push contact is accepted and can break Web Push

**Evidence:** [public-url.mjs](../server/public-url.mjs#L4) returns an empty
string when `BOOKERS_PUBLIC_URL` is unset. Startup calls it only to reject an
invalid supplied value in [start.mjs](../server/start.mjs#L35). When no
contact is configured, [mailbox-push.mjs](../server/services/mailbox-push.mjs#L31)
omits the VAPID `sub` claim, while delivery failures are settled without
surfacing them to the caller. The deployment guide marks the variable
required but incorrectly says the server refuses to start when it is absent:
[deployment-coolify.md](./deployment-coolify.md#L61).

**Reproduction:** Leave `BOOKERS_PUBLIC_URL` and `BOOKERS_PUSH_SUBJECT` unset.
The application can start and `/health` can return success, but the generated
push authorization has no `sub` claim. No real push request was made in this
review.

**Impact:** Push subscription setup can appear successful while later
notifications are rejected by push services, with no operator-visible
configuration failure.

**Recommended correction:** Require a valid HTTPS public URL (or a validated
`BOOKERS_PUSH_SUBJECT`) for production push operation, and fail startup or
report a clear disabled state rather than silently emitting an incomplete
VAPID token. Align the deployment guide with actual validation behavior.

#### PR-M-03 — Login throttling groups all users behind the reverse proxy

**Evidence:** [session-controller.mjs](../server/controllers/session-controller.mjs#L134)
keys the in-memory attempt limit on `req.socket.remoteAddress`. The proposed
deployment sends client traffic through Cloudflare Tunnel and Coolify's proxy;
the Node server therefore sees its immediate proxy peer rather than each
visitor. No trusted client-IP handling is present in the server.

**Reproduction:** In the proposed proxied topology, inspect the peer address
received by the application for requests from different clients. If it is the
same proxy address, 12 failed sign-in/pairing attempts consume the shared
10-minute bucket and later clients receive `429` before authentication is
checked. This was not exercised against a live Coolify proxy.

**Impact:** A client can temporarily block new sign-ins and tablet pairing
for every user routed through that proxy. Existing authenticated sessions are
not directly revoked.

**Recommended correction:** Rate-limit using a client identity derived only
from a verified, trusted proxy configuration, and/or add account-scoped
throttling. Do not trust arbitrary forwarded-IP headers from directly
reachable clients. Add a reverse-proxy test.

#### PR-M-04 — Two administrator write routes lack consistent CSRF request checks

**Evidence:** The Admin settings write route requires
`X-Bookers-Upload: 1` and JSON content type in
[settings-controller.mjs](../server/controllers/settings-controller.mjs#L47).
The `POST /api/admin/members` and `POST /api/admin/members/:id/frame` handlers
check for an administrator session but do not require the same action header,
JSON content type, or an Origin/CSRF token:
[settings-controller.mjs](../server/controllers/settings-controller.mjs#L73)
and [settings-controller.mjs](../server/controllers/settings-controller.mjs#L175).
The shared JSON reader parses the body without checking its content type:
[read-json.mjs](../server/read-json.mjs#L1).

**Reproduction:** Static comparison of these handlers with adjacent
administrator writes confirms the missing checks. The current UI also sends
no action header for these two requests in
[Admin.vue](../src/Admin.vue#L916) and
[Admin.vue](../src/Admin.vue#L935). No cross-origin request was made.

**Impact:** If an attacker can run script from a same-site sibling origin,
browser-held administrator cookies may accompany a cross-origin simple
request. The affected operations can add a family member or change picture
frame settings. This is not an authentication bypass and requires that
same-site origin condition.

**Recommended correction:** Apply a consistent anti-CSRF check to both
routes, such as the existing custom action header plus strict JSON content
type, or an explicit CSRF/Origin validation strategy. Update the UI and add
tests that reject writes missing the required protection.

#### PR-M-05 — Restore commands can target the wrong volume or delete before archive validation

**Evidence:** [deployment-coolify.md](./deployment-coolify.md#L35) assumes a
volume name of `<application UUID>-data`. The backup and restore commands use
that assumed name at [lines 130](./deployment-coolify.md#L130) and
[146](./deployment-coolify.md#L146). Docker's `-v` syntax can create a new
named volume when the supplied name does not exist. The restore shell removes
the target database and media before copying the extracted files at
[line 162](./deployment-coolify.md#L162). The guide takes a pre-restore
snapshot, which provides a recovery path, but the actual mount and downloaded
backup were not available to verify.

**Reproduction:** On the Coolify host, compare the actual application's
container mount and named volume with the documented `$APP-data` value. Also
inspect the backup archive's root entries and confirm it contains a usable
`photos.sqlite` and `media/` before running the restore commands. Neither
check was possible in this review.

**Impact:** A wrong volume name may cause commands to operate on a newly
created, unrelated volume while leaving the application's actual storage
untouched. An unexpected archive layout can fail after the target files have
been removed; recovery then depends on the pre-restore snapshot.

**Recommended correction:** Verify and document the actual volume name and
container mount from Coolify. Add explicit preflight checks for the archive
files and volume before any deletion, and test the full restore using a copy
of the verified backup before production cutover.

### Low

#### PR-L-01 — Render deployment remains configured during the staged cutover

**Evidence:** [deploy.yml](../.github/workflows/deploy.yml#L1) still triggers
a Render deploy on pushes to `main`, and [render.yaml](../render.yaml) remains
in the repository. The deployment guide explicitly defers removal until
after cutover at [deployment-coolify.md](./deployment-coolify.md#L101).

**Reproduction:** A push to `main` continues to invoke the Render deploy hook
while the workflow and repository secret remain configured.

**Impact:** This is a staged-migration issue, not a runtime dependency of the
standalone container. Until cleanup, changes continue to deploy to Render
and the repository is not fully independent of Render's deployment
configuration.

**Recommended correction:** After the Coolify cutover is verified, remove
the Render workflow/configuration and obsolete deployment secret in the
planned follow-up. Confirm the Coolify GitHub deployment trigger independently.

#### PR-L-02 — Special Delivery upload state is process-local

**Evidence:** [mailbox-upload.mjs](../server/services/mailbox-upload.mjs#L27)
stores active upload jobs in a process-local `Map`. The existing upload guide
states that requests must reach the same server instance:
[mailbox-video-upload.md](./mailbox-video-upload.md#L15).

**Reproduction:** Inspect the job map and chunk/status routes: a request
routed to another process, or an upload interrupted by a container restart,
cannot resume the in-memory job.

**Impact:** Horizontal scaling without sticky routing breaks in-progress
uploads; a restart requires the user to retry that upload. The current
single-container Coolify design is compatible if kept to one replica.

**Recommended correction:** Explicitly document and retain a single
application replica for this deployment. Treat interrupted uploads as
retryable and verify stale temporary-file cleanup during operations.

## Architecture and functional integrity assessment

- **Separation and hosting:** The production Node server serves the Vue build
  and API from one origin, which preserves the existing cookie and API model.
  The Docker image uses Node 24, installs FFmpeg/FFprobe, runs as the `node`
  user, and has a container health check. These properties were inspected but
  not built or run here.
- **Render and agent-platform:** The reviewed runtime source no longer
  contains the hardcoded `agent-platform` URL in the geocoder or push-contact
  defaults; those paths use `BOOKERS_PUBLIC_URL`/`BOOKERS_PUSH_SUBJECT`.
  Render's deployment workflow and `render.yaml` remain as described in
  PR-L-01. No runtime dependency on the Python service was found.
- **Authentication and privacy:** Production routing requires a session for
  API routes other than session endpoints. Tablet photo and mailbox access
  is scoped to the paired member, and administrator routes check the
  administrator role. Session cookies are HttpOnly/SameSite=Lax and become
  Secure when HTTPS is enabled. Existing tests cover pairing, unpairing,
  permissions, and profile isolation. The two missing request protections
  and proxy-rate-limit behavior are PR-M-03 and PR-M-04.
- **Data and uploads:** SQLite uses WAL, a busy timeout, foreign keys, and
  versioned migrations. The proposed database path `/data/photos.sqlite`
  places the existing sibling `media/` directory on the same persistent
  volume. Photo/video upload paths validate recipient IDs, content signatures,
  and size limits; Special Delivery performs bounded chunk uploads and
  compression. The backup script uses `VACUUM INTO` for a consistent SQLite
  snapshot. No actual backup restore, volume remount, redeploy, or migration
  against the 47 MB backup was performed.
- **Dashboard and tablet experience:** The reviewed frontend has dedicated
  profile themes, timezone-based day/night greetings, trip and travel views,
  albums, mailbox, comments, WhatsApp actions, and an idle picture frame.
  The manifest specifies fullscreen landscape mode; the UI includes
  responsive layouts and many 44-pixel touch targets. Existing E2E tests
  cover pairing, albums, mailbox, admin flows, travel, profile photos, and
  idle-frame behavior. PR-M-01 is the confirmed feature-control mismatch.
- **Reliability:** Dashboard data refreshes periodically and preserves
  already-loaded content when some requests fail. The service worker supports
  push but does not cache the application shell or data for offline use. A
  tablet therefore needs network access after a restart; offline-after-restart
  behavior was not verified as an intended requirement. Device sessions are
  intentionally long-lived and can be revoked by an administrator; stolen
  tablets remain paired until manually unpaired.
- **WhatsApp:** Provider selection and sending code are present, including
  configuration for YCloud or Meta and phone numbers stored in family-member
  records. Automated API tests use mocks; no real WhatsApp message or call
  was sent. Push notification provider behavior is likewise untested live.

## Independent verification results

- Fetched `origin/main`; verified the reviewed base SHA above matches local
  `main` and `HEAD`.
- Inspected the production server, schema/migrations, repositories,
  controllers, upload and messaging services, frontend components, deployment
  files, and existing tests.
- Reviewed the API and E2E test files for sessions, data isolation, uploads,
  albums, mailbox, travel, settings, picture-frame behavior, and deployment.
- `git diff --check` passed for tracked changes (Git emitted line-ending
  normalization warnings only).
- Attempted `npm test` and `npm run build`; both could not start because
  `npm` is not installed or on `PATH`. The `node`, `npm`, and `docker`
  executables were not found in the environment. Therefore the API regression
  suite, frontend type/build checks, browser E2E suite, and production Docker
  image were **not independently run**.
- No live Cloudflare Tunnel/Coolify host, browser-on-tablet, 47 MB backup
  archive, or production secrets were available. No live network/provider
  integrations were exercised.

## Untested areas and limitations

- Exact archive format, root layout, database integrity, and media contents
  of the downloaded backup.
- Actual Coolify persistent-volume name, mount, ownership, replacement
  behavior during redeploy, and restore/rollback procedure.
- Docker build and health-check behavior under Coolify, including the actual
  Cloudflare-to-proxy path and TLS cookie behavior.
- Actual WhatsApp/YCloud/Meta delivery, browser push delivery, and calling
  handoff on the target tablets.
- Physical landscape tablet accessibility, screen-reader use, wake-lock
  support, long-duration kiosk use, and recovery after Wi-Fi or power loss.
- Day/night transitions and all frame-setting variations in a running
  browser; the frame-setting mismatch was established by source inspection.
- No production database was opened, and no existing production record was
  modified.

## Owner decisions required

1. Confirm whether the Coolify release must support only one replica. The
   current SQLite and in-memory upload design is best operated as a single
   instance.
2. Confirm the exact backup archive format and validate its `photos.sqlite`
   and `media/` layout; confirm the actual Coolify volume name before running
   destructive restore commands.
3. Decide whether the public portal URL is mandatory for all production
   deployments and whether Web Push should be disabled or startup-blocking
   when no valid VAPID contact is configured.
4. Confirm the Render retirement point after Coolify cutover, then remove the
   Render workflow, configuration, and secret as described in the guide.
5. Confirm whether offline loading after a tablet restart is an operational
   requirement; the current app shell is not cached for offline use.

## Owner Decision Record

All proposed owner decisions were approved by the owner on 2026-12-19.

| ID | Approved decision | Resolves |
| --- | --- | --- |
| GP-OD-01 | Operate a single application replica. No horizontal scaling required. | Owner decision 1; PR-L-02 |
| GP-OD-02 | Validate the backup contents and persistent volume before restoration. | Owner decision 2; PR-M-05 |
| GP-OD-03 | Require a valid production URL and prevent silently misconfigured Web Push. | Owner decision 3; PR-M-02 |
| GP-OD-04 | Retain Render until Coolify deployment, data restoration and owner testing are successful. | Owner decision 4; PR-L-01 |
| GP-OD-05 | Defer offline loading after tablet restarts. | Owner decision 5 |
| GP-OD-06 | Accept interrupted video uploads requiring a retry. Document this limitation. | PR-L-02 |

### Finding dispositions

| Finding | Disposition |
| --- | --- |
| PR-M-01 | Corrected; awaiting independent re-review. |
| PR-M-02 | Corrected per GP-OD-03; awaiting independent re-review. |
| PR-M-03 | Corrected; awaiting independent re-review. |
| PR-M-04 | Corrected; awaiting independent re-review. |
| PR-M-05 | Corrected per GP-OD-02; awaiting independent re-review. |
| PR-L-01 | Deferred until successful production cutover (GP-OD-04). |
| PR-L-02 | Accepted operational limitation (GP-OD-01, GP-OD-06); documented. |

The corrections, and the evidence for each, are in
[production-readiness-remediation.md](./production-readiness-remediation.md).
This record does not change the verdict above. Do not merge or deploy until
the corrections have been independently approved.

## Production deployment recommendation

Do not cut over or represent this implementation as production-approved yet.
First ensure the intended deployment patch is committed through the normal
review path, address PR-M-01 through PR-M-05, and verify the actual Coolify
volume and backup archive. Then run the API regression suite, frontend build,
browser E2E suite, Docker build, health check, and a restore rehearsal using a
copy of the backup. Keep the Render retirement as a deliberate post-cutover
step, and retain a verified rollback snapshot until the restored portal has
been checked by the owners.
