# Special Delivery video upload

Special Delivery uploads use authenticated 2 MiB chunks to avoid sending the entire video in a single HTTP request. Photos retain the 12 MiB per-file limit. Up to six original attachments totaling 1 GiB are accepted; the delivered message must be at most 150 MiB. Videos are compressed automatically only if the combined size exceeds 150 MiB. The original device files are never modified.

## Deployment requirement

The Docker image used for the standalone Coolify deployment installs FFmpeg and FFprobe (Debian packages, with libx264 and AAC); see [deployment-coolify.md](deployment-coolify.md). Render’s native Node runtime already provides FFmpeg (see https://render.com/docs/native-runtimes). Confirm FFprobe and the supported encoders in the runtime. For other hosts, install FFmpeg **and** FFprobe on the machine running the Node server before using automatic compression. The installed FFmpeg build must include the libx264 and AAC encoders.

- Ubuntu/Debian: `sudo apt-get install ffmpeg`
- macOS with Homebrew: `brew install ffmpeg`
- Managed/container deployment: include FFmpeg in the runtime image or build/install configuration.

Verify `ffmpeg -version`, `ffprobe -version`, and `ffmpeg -encoders` from the same runtime environment as Node. If the binaries are not on PATH, configure `BOOKERS_FFMPEG` and `BOOKERS_FFPROBE` with their absolute paths. Smaller deliveries do not require FFmpeg. Oversized deliveries are rejected before transfer if compression tools are absent.

Ensure the media volume has enough free space for one source upload (up to 1 GiB) at a time, temporary transcodes, and saved deliveries. The app checks available disk space before transfer. The current Render configuration specifies 512 MB of memory and half a CPU, so compression uses one FFmpeg thread and one concurrent upload to limit resource use. Very large/high-resolution videos may be slow or require a larger instance; test before changing the plan. Incomplete uploads expire after an hour of inactivity; cancelled or failed uploads are removed, with stale temporary directories from restarts swept on future uploads. Upload requests must allow 2 MiB bodies. Processing runs separately from HTTP requests; the frontend polls until it completes. The upload state lives in the Node process, so route all upload requests to the same server instance. The Coolify deployment therefore runs exactly one replica (GP-OD-01). An upload interrupted by a restart or redeploy cannot resume, and the sender retries it; this is an accepted limitation (GP-OD-06).

The final video is encoded as H.264/AAC MP4 at up to 1280 pixels on the long edge; the bitrate is constrained by the available attachment budget. Very long clips or unsupported/corrupt files can still fail and should be shortened/re-exported. Review deployment and test on an actual iPhone and Galaxy tablet.
