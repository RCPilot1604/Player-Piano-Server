# Automatic Synology releases

Pull requests targeting `main` run the Angular and Node tests, the Angular production build, and an ARM64 backend image build with HTTP and Socket.IO smoke tests. Git history, the browser output, and the packaged backend's application directory must pass Gitleaks. A push to `main`, including a PR merge, runs those checks again and can deploy both builds. PR jobs have read-only repository access and no production environment.

## Prepare the NAS

1. Back up the running Compose project, the published UI, and the library data. Keep the existing NGINX configuration, private HTTPS certificate, and browser authentication.
2. Tag the image from the **running** backend as the initial active image. Replace the example project name and project path with the values from Container Manager. On DSM installations that provide `docker-compose`, substitute that command for `docker compose`.

   ```sh
   cd /volume1/docker/player-piano || exit 1
   backend_id=$(sudo docker compose -p player-piano ps -q backend)
   test -n "$backend_id" || exit 1
   old_image=$(sudo docker inspect --format '{{.Image}}' "$backend_id")
   test -n "$old_image" || exit 1
   sudo docker image tag "$old_image" player-piano-backend:active
   ```

3. Edit the NAS's `docker-compose.yml`. Replace `build: ./server` in the `backend` service with `image: player-piano-backend:active`. Preserve the data mount, port mappings, restart policy, and NGINX block. Apply the Compose setting and verify the existing app still works. The deployment requires `published/releases/` and uses the existing NGINX configuration that reads `published/current` and falls back to `published/releases/bootstrap`.
4. In DSM, install **WebDAV Server** and enable HTTPS only on TCP `5006`. Assign the certificate for the NAS MagicDNS hostname. Create the `piano-deploy` share with `inbox` and `status` subfolders. Create the non-admin `piano_ci` user with a random 64-character hexadecimal password. Give that user the WebDAV application privilege, write access to `inbox`, and read-only access to `status`. Deny the user access to the project, library, other shares, and DSM administration. Use a staging quota where supported. Verify that the account can upload and rename a test file in `inbox` and can read a receipt in `status`.
5. Generate a dedicated signing key on a trusted machine.

   ```sh
   umask 077
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out release.key
   openssl pkey -in release.key -pubout -out release.pub
   ```

6. Install `release.pub` and [activate-release.py](activate-release.py) in a root-controlled directory such as `/volume1/piano-ci-admin`, outside the project and staging shares. The upload user must never be able to change the trusted key or the activation script. Keep the private key in the GitHub production secret and an offline backup if needed.
7. Confirm the NAS has Python 3.8 or newer, OpenSSL, and the Docker CLI. In **DSM → Control Panel → Task Scheduler**, create a scheduled **User-defined script** running as `root`. Use a one-minute interval if available. Enable task logging, substitute the actual paths and project name, and run the task once with an empty inbox.

   ```sh
   export PATH=/usr/local/bin:/usr/bin:/bin
   /usr/bin/python3 /volume1/piano-ci-admin/activate-release.py \
     /volume1/docker/player-piano /volume1/piano-deploy player-piano
   ```

The workflow uploads the bundle first and completes the release by renaming the signature into place. The local task verifies the signature before unpacking the release. It starts and checks the backend, then atomically changes the Angular release pointer. A failed health check restores the previous backend. The next task run can recover an interrupted activation from its local journal. Backend updates restart the playback service and can interrupt an active session.

## Configure Tailscale and GitHub

1. Allow `tag:piano-ci` to reach `tag:piano-nas` on TCP `5006` only. Narrow any broader rule that also matches these tags, since Tailscale grants are additive. Keep WebDAV off the internet. Verify that a normal LAN client and an unprivileged tailnet device cannot reach the upload service.
2. In **Tailscale → Trust credentials**, create a GitHub OpenID Connect credential. Use issuer `https://token.actions.githubusercontent.com` and **Auth Keys → Write** scoped to `tag:piano-ci`. For a repository using legacy subjects, enter `repo:RCPilot1604/Player-Piano-Server:environment:piano-production`. If the repository uses immutable subjects, enter the matching subject with its owner and repository IDs. Set these exact custom claims.

   | Claim | Value |
   | --- | --- |
   | `ref` | `refs/heads/main` |
   | `event_name` | `push` |
   | `workflow_ref` | `RCPilot1604/Player-Piano-Server/.github/workflows/synology.yml@refs/heads/main` |

3. In **GitHub → Settings → Environments**, create `piano-production` and restrict it to `main`. Leave required reviewers off for automatic releases. Set these environment values.

   | Kind | Name | Value |
   | --- | --- | --- |
   | Variable | `NAS_HOST` | NAS MagicDNS hostname, without scheme or port |
   | Variable | `NAS_TAILSCALE_IP` | NAS Tailscale IPv4 address |
   | Variable | `TS_CLIENT_ID` | Tailscale federated credential client ID |
   | Variable | `TS_AUDIENCE` | Tailscale federated audience |
   | Secret | `NAS_WEBDAV_PASSWORD` | The staging user's 64-character hexadecimal password |
   | Secret | `NAS_RELEASE_PRIVATE_KEY` | The complete private PEM from step 5 |

4. Enable GitHub secret scanning and Push Protection where available. Protect `main` with PR reviews, require both **Smoke tests and Angular build** and **ARM64 backend build and smoke test** after the first PR runs, and require review for changes to `.github/workflows/`, `deploy/`, and `server/Dockerfile`. If you permit direct pushes, scope the bypass to trusted maintainers.
5. Verify the PR runs both jobs and skips deployment. Merge it between playback sessions. Watch the `main` run for the NAS activation receipt, then check browser HTTPS login, the song library, and the WebSocket connection. If applicable, verify the ESP32 reconnects. If `main` moves before an older run starts uploading, the older run stops and the newer run can deploy.

Keep at least the current and previous UI releases and the `player-piano-backend:previous` image. Old receipts and incomplete uploads can be removed from the staging share once they are outside the release window. If a release needs manual rollback, disable the scheduled task while restoring the previous image and release link.
