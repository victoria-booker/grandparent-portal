#!/bin/sh
# Restores a Grandparent Portal backup bundle into the application's existing Docker volume.
# Run on the Coolify server, as a user that can run docker, with the application STOPPED.
#
#   sh coolify-restore.sh <backup.tar.gz> <volume name> <application image>
#
# Get the volume name and image from the running application first (see docs/deployment-coolify.md).
# Nothing in the volume changes until every check below has passed, the current contents have been
# saved to an archive, and the new files have been copied in next to them.
set -eu

fail() { echo "✗ $*" >&2; exit 1; }
step() { echo "→ $*"; }

[ $# -eq 3 ] || fail "Usage: sh coolify-restore.sh <backup.tar.gz> <volume name> <application image>"
archive=$1 volume=$2 image=$3
command -v docker >/dev/null || fail "docker is not available."

# --- Preflight: nothing is changed yet ---
step "Checking the archive, volume and image"
[ -f "$archive" ] || fail "Archive $archive not found."
archive=$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")
# A mistyped name must not create a new, empty volume (docker -v would silently do that).
docker volume inspect "$volume" >/dev/null 2>&1 || fail "Volume $volume does not exist. Copy the exact name from the running application."
docker image inspect "$image" >/dev/null 2>&1 || fail "Image $image is not on this server."
running=$(docker ps -q --filter "volume=$volume")
[ -z "$running" ] || fail "A running container is using $volume. Stop the application in Coolify first."

staging=$(mktemp -d "${TMPDIR:-/tmp}/gp-restore.XXXXXX")
trap 'rm -rf "$staging"' EXIT
tar xzf "$archive" -C "$staging" --no-same-owner --no-same-permissions || fail "The archive could not be unpacked."
chmod -R a+rX "$staging"

step "Verifying the backup contents (database integrity and every referenced media file)"
docker run --rm --network none -v "$staging":/restore:ro --entrypoint node "$image" \
  server/verify-backup.mjs /restore || fail "The backup failed verification. The volume has not been changed."

# --- Keep the current contents ---
saved="$(dirname "$archive")/gp-pre-restore-$(date +%Y%m%d-%H%M%S).tgz"
step "Saving the volume's current contents to $saved"
docker run --rm --network none --user 0 -v "$volume":/data:ro -v "$(dirname "$saved")":/out --entrypoint tar "$image" \
  czf "/out/$(basename "$saved")" -C /data . || fail "Could not save the current contents. The volume has not been changed."
tar tzf "$saved" >/dev/null || fail "The saved archive $saved is unreadable. The volume has not been changed."

# --- Copy in beside the old data, then swap ---
step "Restoring into $volume"
docker run --rm --network none --user 0 -v "$volume":/data -v "$staging":/restore:ro --entrypoint sh "$image" -c '
  set -eu
  rm -rf /data/.restore-new /data/.restore-old
  mkdir /data/.restore-new /data/.restore-old
  cp -a /restore/. /data/.restore-new/
  [ -f /data/.restore-new/photos.sqlite ]
  for entry in photos.sqlite photos.sqlite-wal photos.sqlite-shm media; do
    if [ -e "/data/$entry" ]; then mv "/data/$entry" /data/.restore-old/; fi
  done
  mv /data/.restore-new/* /data/
  rmdir /data/.restore-new
  mkdir -p /data/media
  chown -R 1000:1000 /data
  chmod 700 /data
  rm -rf /data/.restore-old
' || fail "The restore did not finish. Restore $saved the same way before starting the application."

step "Checking the restored volume"
docker run --rm --network none --user 1000 -v "$volume":/data:ro --entrypoint node "$image" \
  server/verify-backup.mjs /data || fail "The restored volume failed verification. Restore $saved before starting the application."

echo "✓ Restored. Start the application in Coolify, then check /health and sign in."
echo "  The previous contents are saved in $saved"
