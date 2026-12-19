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
| Replicas | **One.** Never scale this application out (GP-OD-01): the SQLite database and in-progress video uploads belong to a single running container. |

### Persistent storage

Configuration → Persistent Storage → Add → **Volume Mount**

| Field | Value |
| --- | --- |
| Name | `data` |
| Destination path | `/data` |

Coolify creates a Docker named volume, normally `<application UUID>-data`, and reuses it on every deployment. Don't rely on that pattern: before any backup or restore, read the real name from the running container ([Find the volume and image](#find-the-volume-and-image)). The image creates `/data` owned by the unprivileged `node` user (uid 1000), and a new named volume inherits that ownership. If you use a Directory (bind) mount instead, run `chown -R 1000:1000` on the host directory first.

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

Suggested order (Render stays live until steps 1–4 have all succeeded; GP-OD-04):

1. Deploy on Coolify and confirm `/health` (an empty database is fine).
2. At a quiet time, take a snapshot on Render ([below](#take-a-snapshot-on-render)). Uploads made after this point would be lost, so tell the family first.
3. Restore it on Coolify ([below](#restore-into-coolify)). Sign in and check a few photos, videos and mailbox messages.
4. Re-pair the tablets, and have the owners test the portal at the new address.
5. Only then retire Render (deferred finding PR-L-01): suspend the Render service, delete the `RENDER_DEPLOY_HOOK` repository secret, then remove `render.yaml` and `.github/workflows/deploy.yml` in a follow-up pull request. Until then, every push to `main` still deploys to Render as well.

**Before merging:** merging also deploys to Render, which stays live until cutover (GP-OD-04). Render listens beyond the local machine, so the new version refuses to start there unless `BOOKERS_PUBLIC_URL` is set on the Render service. Set it to the Render service's own current public address first. If it is missing, Render keeps serving the previous version and reports the deploy as failed.

When run locally without a public URL (for example `npm run dev`), the portal starts but delivery alerts are off. Turning them on reports "Delivery alerts are not set up on this server", and nothing is sent.

## Restoring data

A backup bundle is a `.tar.gz` archive with `photos.sqlite` and the `media/` directory at its top level. `photos.sqlite` comes from `server/backup.mjs`, which writes a consistent copy of the database even while the server is running; a plain file copy can miss recent changes. Videos and Special Delivery files live in `media/`, while photos are stored inside the database.

### Find the volume and image

Run this on the Coolify server **while the application is running** and keep the two values it prints. The restore script refuses to create a volume that doesn't exist, so a wrong name stops it instead of restoring into an empty, unused volume.

```sh
APP=<application UUID>            # shown in the Coolify URL for the application
CONTAINER=$(docker ps --filter "name=$APP" --format '{{.Names}}' | head -n1)
docker inspect -f '{{range .Mounts}}{{.Type}} {{.Name}} -> {{.Destination}}{{println}}{{end}}' "$CONTAINER"
VOLUME=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$CONTAINER")
IMAGE=$(docker inspect -f '{{.Config.Image}}' "$CONTAINER")
echo "volume=$VOLUME image=$IMAGE"
```

The mount list must show a `volume` mounted at `/data`. If `volume=` is empty, persistent storage is not set up: stop and fix that first, because the application's data is not being kept.

### Take a snapshot on Render

In the Render Shell tab (data in `/var/data`):

```sh
node server/backup.mjs /var/data/photos-snapshot.sqlite
mkdir -p /var/data/gp-restore
mv /var/data/photos-snapshot.sqlite /var/data/gp-restore/photos.sqlite
cp -a /var/data/media /var/data/gp-restore/media
tar czf /var/data/gp-restore.tgz -C /var/data/gp-restore .
```

Copy `/var/data/gp-restore.tgz` off Render (for example with `scp` over the service's SSH address), then delete `/var/data/gp-restore` and the archive on Render.

### Take a snapshot on Coolify

On the Coolify server, with the application running (this uses the container, so it needs no volume name):

```sh
APP=<application UUID>
CONTAINER=$(docker ps --filter "name=$APP" --format '{{.Names}}' | head -n1)
docker exec "$CONTAINER" node server/backup.mjs /data/photos-snapshot.sqlite
mkdir /root/gp-restore
docker cp "$CONTAINER":/data/photos-snapshot.sqlite /root/gp-restore/photos.sqlite
docker cp "$CONTAINER":/data/media /root/gp-restore/media
docker exec "$CONTAINER" rm /data/photos-snapshot.sqlite
tar czf /root/gp-backup-$(date +%F).tgz -C /root/gp-restore . && rm -rf /root/gp-restore
```

### Check a bundle before restoring

`server/verify-backup.mjs` checks a bundle without changing it. It confirms the archive holds only `photos.sqlite` (with an optional `-wal`/`-shm`) and `media/`, that the database passes its integrity check and is a portal database, and that every video and Special Delivery file it refers to exists. It prints what the bundle contains:

```sh
mkdir /tmp/gp-check && tar xzf gp-restore.tgz -C /tmp/gp-check
node server/verify-backup.mjs /tmp/gp-check     # from a checkout of this repository, Node 24
rm -rf /tmp/gp-check
```

The restore script runs this check itself, inside the application image, so this step is optional on the server.

### Restore into Coolify

[`scripts/coolify-restore.sh`](../scripts/coolify-restore.sh) performs the restore. It stops without changing anything if any of these fail:

- the volume exists, so a mistyped name can't create a new one;
- the image is on the server;
- no running container is using the volume;
- the archive unpacks and passes `verify-backup.mjs`.

Only after all of these pass does it change anything:

1. It saves the volume's current contents to `gp-pre-restore-<time>.tgz` beside the archive, and checks that the saved archive reads back.
2. It copies the bundle into the volume next to the existing data, then swaps it in and gives it to uid 1000. Nothing is removed until the new copy is in place.
3. It checks the restored volume again.

To restore:

1. Copy the archive and the script to the server, for example:

   ```sh
   scp gp-restore.tgz scripts/coolify-restore.sh root@<server>:/root/
   ```

2. [Find the volume and image](#find-the-volume-and-image) while the application is running.
3. **Stop** the application in Coolify.
4. Run, with the values from step 2:

   ```sh
   sh /root/coolify-restore.sh /root/gp-restore.tgz "$VOLUME" "$IMAGE"
   ```

   It ends with `✓ Restored` and prints where it saved the previous contents. On any `✗` message, read it: unless it says otherwise, the volume has not been changed.
5. **Start** the application in Coolify. On startup it applies any pending database migrations.
6. Check `/health`, sign in, and open a few photos, a video and a mailbox message.

To undo a restore, stop the application and run the script again with the `gp-pre-restore-<time>.tgz` archive it saved.

The server closes the database cleanly when stopped, so `/data` normally holds a single `photos.sqlite`. If the container was killed, `-wal`/`-shm` files may sit beside it. They hold committed changes, so the pre-restore archive keeps them, and the verifier checks the data in them.

## Backups

The Coolify volume is not a backup. Take a snapshot regularly ([Take a snapshot on Coolify](#take-a-snapshot-on-coolify)) and store the archive off the server. The bundle needs space for the full media library.

## Resources

FFmpeg compression of oversized Special Delivery videos runs one thread and one upload at a time; see [mailbox-video-upload.md](mailbox-video-upload.md). Keep free disk space on the volume for at least one 1 GiB source upload plus its transcode.

## Known limitations

- **Interrupted video uploads must be retried (GP-OD-06, PR-L-02).** A Special Delivery upload in progress is tracked in the running container's memory. If the container restarts or is redeployed mid-upload, that upload is lost and the sender selects the files again. Leftover temporary files are cleaned up by later uploads. Avoid deploying while someone is sending a large video.
- **Single replica only (GP-OD-01).** See [Coolify application settings](#coolify-application-settings).
- **No offline loading after a restart (GP-OD-05, deferred).** A tablet needs a network connection to load the portal after it restarts.

