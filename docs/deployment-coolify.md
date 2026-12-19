# Standalone deployment (Coolify)

The portal runs as a single Docker container built from the repository's `Dockerfile`. Everything that must survive a redeploy (the SQLite database and all uploaded media) lives in `/data` inside the container, which is a persistent volume. Public traffic reaches it through the existing Cloudflare tunnel and Coolify's proxy, which terminate HTTPS; the container itself speaks plain HTTP.

```
Browser ──HTTPS──▶ Cloudflare ──tunnel (bbo-server)──▶ Coolify proxy :80 ──HTTP──▶ container :4173
                                                                                     └─ /data (volume)
```

## Coolify application settings

| Setting | Value |
| --- | --- |
| Project | House of Booker |
| Application name | `grandparent-portal` |
| Source | GitHub repository `grandparent-portal`, branch `main` |
| Build pack | Dockerfile |
| Base directory | `/` |
| Dockerfile location | `/Dockerfile` |
| Ports Exposes | `4173` |
| Ports Mappings | leave empty (traffic arrives through the proxy, not a host port) |
| Domains | `https://gp-portal.bboperators.com` |
| Redirect HTTP to HTTPS | **Disabled**, because Cloudflare already redirects. Leaving it on behind the tunnel causes `TOO_MANY_REDIRECTS` |
| Automatic deployment | Enabled (deploys every push to `main`) |

### Persistent storage

Configuration → Persistent Storage → Add → **Volume Mount**

| Field | Value |
| --- | --- |
| Name | `data` |
| Destination path | `/data` |

Coolify creates a Docker named volume called `<application UUID>-data` and reuses it on every deployment. The image creates `/data` owned by the unprivileged `node` user (uid 1000), and a new named volume inherits that ownership. If you use a Directory (bind) mount instead, run `chown -R 1000:1000` on the host directory first.

Deleting the application in Coolify deletes its volumes by default. Untick "Permanently delete all volumes" if you ever delete and recreate the application. Persistent storage is not a backup; see [Backups](#backups).

### Health check

Configuration → Healthcheck → Enabled, type **HTTP**

| Field | Value |
| --- | --- |
| Method | `GET` |
| Scheme | `http` |
| Host | `localhost` |
| Port | `4173` (or leave empty to use Ports Exposes) |
| Path | `/health` |
| Expected status | `200` |
| Interval / Timeout / Retries / Start period | `30` / `5` / `3` / `20` |

`/health` needs no sign-in. It returns `{"status":"ok"}` with status 200 when the database answers, and 503 otherwise. Coolify runs the check inside the container with `curl`, which is installed in the image. When the dashboard health check is enabled, it replaces the image's own `HEALTHCHECK`, which has the same settings.

### Environment variables

The image already sets `PORT=4173`, `BOOKERS_HOST=0.0.0.0`, `BOOKERS_HTTPS=1`, `BOOKERS_PHOTO_DB=/data/photos.sqlite` and `NODE_ENV=production`. Do not override them in Coolify.

| Variable | Required | Value / purpose |
| --- | --- | --- |
| `BOOKERS_PUBLIC_URL` | **Yes** | `https://gp-portal.bboperators.com`. Used as the contact address in push notifications (Apple requires one) and in the place-search User-Agent. The server refuses to start if this is missing or not a plain `https://` URL whenever it listens beyond the local machine, which it always does in this image (GP-OD-03). |
| `BOOKERS_CLIENT_IP_HEADER` | **Yes** | `cf-connecting-ip`. Cloudflare puts each visitor's address in this header, so a visitor who keeps entering wrong passwords or codes is limited without locking out everyone else. The header is trusted only on connections from Coolify's proxy (loopback or private-network addresses), never from a client connecting directly. Without it, every visitor shares one limit, and the server logs a warning at startup. |
| `BOOKERS_BASE_PATH` | No | Leave **unset**. The portal is served from the root of its own domain. |
| `BOOKERS_YCLOUD_API_KEY`, `BOOKERS_YCLOUD_SENDER` | For WhatsApp | Copy from the current host. Mark the API key as a secret. |
| `BOOKERS_WHATSAPP_ACCESS_TOKEN`, `BOOKERS_WHATSAPP_PHONE_NUMBER_ID`, `BOOKERS_WHATSAPP_API_VERSION`, `BOOKERS_WHATSAPP_PHOTO_TEMPLATE`, `BOOKERS_WHATSAPP_ALERT_TEMPLATE`, `BOOKERS_WHATSAPP_ALERT_PROFILE`, `BOOKERS_WHATSAPP_RECIPIENT_V`, `BOOKERS_WHATSAPP_RECIPIENT_C` | For WhatsApp | Copy whichever are set on the current host. Mark tokens as secrets. |
| `BOOKERS_PUSH_SUBJECT` | No | Overrides the push contact. Must be a `mailto:` address or an `https://` URL, or the server refuses to start. Defaults to `BOOKERS_PUBLIC_URL`. It does not replace `BOOKERS_PUBLIC_URL`, which is still required. |
| `BOOKERS_GEOCODER_URL`, `BOOKERS_MAP_TILES`, `BOOKERS_MAP_ATTRIBUTION` | No | Only if the current host overrides the map defaults. |
| `BOOKERS_FFMPEG`, `BOOKERS_FFPROBE` | No | Not needed: FFmpeg and FFprobe are installed in the image. |

None of these are needed at build time, so leave "Build Variable" unticked.

### Cloudflare tunnel

Route the public hostname `gp-portal.bboperators.com` on the existing `bbo-server` tunnel to Coolify's proxy, the same way as the other applications on that server (normally service `http://localhost:80`). Cloudflare handles visitor HTTPS, and the hop from the tunnel to Coolify is HTTP. Keep the server's ports 80 and 443 closed to the internet so all traffic arrives through the tunnel. Cloudflare then always sets `cf-connecting-ip` itself, and a visitor can't supply their own.

## First deployment

1. Create the application and settings above, then deploy.
2. Check `https://gp-portal.bboperators.com/health` returns `{"status":"ok"}`.
3. Either [restore the existing data](#restoring-data) or, for a fresh start, create the first admin invite from the application's **Terminal** tab in Coolify:

   ```sh
   node server/invite.mjs Victoria
   ```

## Moving from Render

Sign-ins, paired tablets and notification permissions belong to a web address, so they do not carry over to the new domain even though the database does. After cutover:

- Admins sign in again at the new address.
- Each family tablet must be re-paired from the admin page, and its home-screen shortcut re-added from the new address.
- Anyone who had mailbox notifications turned on turns them on again.

Photos, albums, videos, mailbox messages, comments, travel data, settings and family members all transfer with the restore below.

Suggested order:

1. Deploy on Coolify and confirm `/health` (empty database is fine).
2. At a quiet time, take a snapshot on Render ([below](#1-take-a-snapshot-on-the-current-host)). Uploads made after this point would be lost, so tell the family first.
3. Restore it on Coolify, sign in, and check a few photos, videos and mailbox messages.
4. Re-pair the tablets.
5. Retire Render: suspend the Render service, delete the `RENDER_DEPLOY_HOOK` repository secret, then remove `render.yaml` and `.github/workflows/deploy.yml` in a follow-up pull request. Until then, every push to `main` still deploys to Render as well.

**Before merging:** merging also deploys to Render, which stays live until cutover (GP-OD-04). Render listens beyond the local machine, so the new version refuses to start there unless `BOOKERS_PUBLIC_URL` is set on the Render service. Set it to the Render service's own current public address first. If it is missing, Render keeps serving the previous version and reports the deploy as failed.

When run locally without a public URL (for example `npm run dev`), the portal starts but delivery alerts are off. Turning them on reports "Delivery alerts are not set up on this server", and nothing is sent.

## Restoring data

A restore replaces the database and media in the volume with a backup bundle: a `.tar.gz` archive with `photos.sqlite` and the `media/` directory at its top level. Take the snapshot with `server/backup.mjs` (below). If you copy `photos.sqlite` directly instead, stop the server first, or the copy can miss recent changes still held in `photos.sqlite-wal`.

### 1. Take a snapshot on the current host

`server/backup.mjs` writes a consistent copy of the live database. It is safe to run while the server is running, and it copes with WAL mode, which a plain file copy does not.

**On Render** (Shell tab; data in `/var/data`):

```sh
node server/backup.mjs /var/data/photos-snapshot.sqlite
mkdir -p /var/data/gp-restore
mv /var/data/photos-snapshot.sqlite /var/data/gp-restore/photos.sqlite
cp -a /var/data/media /var/data/gp-restore/media
tar czf /var/data/gp-restore.tgz -C /var/data/gp-restore .
```

Copy `/var/data/gp-restore.tgz` off Render (for example with `scp` over the service's SSH address), then delete `/var/data/gp-restore` and the archive on Render.

**On Coolify** (to back up or move this deployment), run on the server:

```sh
APP=<application UUID>            # shown in the Coolify URL for the application
CONTAINER=$(docker ps -q --filter "name=$APP" | head -n1)
VOLUME="$APP-data"
docker exec "$CONTAINER" node server/backup.mjs /data/photos-snapshot.sqlite
mkdir -p /root/gp-restore
docker run --rm -v "$VOLUME":/data -v /root/gp-restore:/out debian:bookworm-slim sh -c \
  'mv /data/photos-snapshot.sqlite /out/photos.sqlite && cp -a /data/media /out/media'
tar czf /root/gp-restore-$(date +%F).tgz -C /root/gp-restore . && rm -rf /root/gp-restore
```

### 2. Restore into Coolify

Copy the archive to the Coolify server (for example `scp gp-restore.tgz root@<server>:/root/`), then on the server:

```sh
mkdir -p /root/gp-restore
tar xzf /root/gp-restore.tgz -C /root/gp-restore   # gives /root/gp-restore/photos.sqlite and /root/gp-restore/media
APP=<application UUID>
VOLUME="$APP-data"
```

1. **Stop** the application in Coolify. Never restore under a running server.
2. Keep a copy of what is in the volume now:

   ```sh
   docker run --rm -v "$VOLUME":/data -v /root:/out debian:bookworm-slim \
     tar czf /out/gp-pre-restore-$(date +%F).tgz -C /data .
   ```

3. Replace the data and give it back to the `node` user:

   ```sh
   docker run --rm -v "$VOLUME":/data -v /root/gp-restore:/restore:ro debian:bookworm-slim sh -c '
     set -e
     rm -rf /data/photos.sqlite /data/photos.sqlite-wal /data/photos.sqlite-shm /data/media
     cp /restore/photos.sqlite /data/photos.sqlite
     if [ -d /restore/media ]; then cp -a /restore/media /data/media; fi
     chown -R 1000:1000 /data
     chmod 700 /data'
   ```

4. **Start** the application. On startup it applies any pending database migrations.
5. Check `/health`, sign in, and open a few photos, a video and a mailbox message.

If something is wrong, stop the application and repeat step 3 using the `gp-pre-restore` archive (extract it to a directory first).

## Backups

The Coolify volume is not a backup. Take a snapshot regularly with the "On Coolify" commands above and store the archive off the server. The bundle needs space for the full media library.

## Resources

FFmpeg compression of oversized Special Delivery videos runs one thread and one upload at a time; see [mailbox-video-upload.md](mailbox-video-upload.md). Keep free disk space on the volume for at least one 1 GiB source upload plus its transcode.
