# Pull verified Player Piano releases on Synology

GitHub Actions tests, audits, and scans the exact commit on protected `main`. It
publishes the Angular browser files and the ARM64 backend image as an immutable
Synology release. DSM checks GitHub every five minutes over outbound HTTPS.
GitHub reports publication, and the DSM task log records which commit went live.
The NAS verifies GitHub's attestation before unpacking a release.

## GitHub

Enable **Settings → General → Releases → Enable release immutability**.
Keep Push Protection and the three required PR smoke checks on `main`. Only the
publishing job receives release-write and attestation permissions through
GitHub's automatic job token. The NAS downloads these public, scanned assets
anonymously. A personal access token, signing key, WebDAV, and CI tailnet access
are unnecessary for this flow.

Review the workflow, installer, and verifier together in the deployment PR.
After it merges, look for a published `synology-<run>-<attempt>-<sha>` release
with `release.tar` and `release.sigstore.jsonl`.

## Install the optional MAESTRO MIDI catalog

Back up the library data and verify the running backend release includes catalog
support. Download the MAESTRO v3.0.0 **MIDI-only** archive from the
[dataset page](https://magenta.withgoogle.com/datasets/maestro#v300) and verify its
published SHA-256. Extract the catalog into the existing data directory beside
the configured database:

    data/
      db.json
      catalog/
        maestro-v3.0.0/
          maestro-v3.0.0.json
          2004/
          ...

With the piano idle, restart the backend. It imports only metadata and creates
the Classical category if necessary. The MIDI files remain in the catalog
directory and do not enter the image, public release, or upload directory.
Restarting with the same manifest does not restore deleted catalog entries.
The catalog is provided under CC BY-NC-SA 4.0.

Verified on branch-music-repo-extension with Node.js 22.23.5 on 13 December
2026. All 24 backend and 12 Chrome Headless tests passed, and the production UI
built. All 1,276 files in the checksum-verified MAESTRO archive passed the
server MIDI parser.

## Prepare the NAS while the live site is running

Use the existing Container Manager project and actual volume path. The examples
assume the project is named `player-piano` and the folder mapped to
`Q:\player-piano` is `/volume1/docker/player-piano`. The staged installer and
activator go in `ci-staging` inside that share. Commands below run in an
authenticated NAS administrator shell or in a one-shot DSM user-defined task
running as root. GitHub receives no NAS credentials.

1. Copy the reviewed scripts into a private root-owned directory before running
   them. Verify both hashes against the reviewed copies on your computer or the
   trusted handoff, independently of the SMB share.

   ```sh
   sudo install -d -m 0700 -o root -g root /volume1/piano-ci-admin
   sudo cp /volume1/docker/player-piano/ci-staging/bootstrap.py /volume1/piano-ci-admin/bootstrap.py
   sudo cp /volume1/docker/player-piano/ci-staging/activate-release.py /volume1/piano-ci-admin/activate-release.py
   sudo chmod 0600 /volume1/piano-ci-admin/bootstrap.py /volume1/piano-ci-admin/activate-release.py
   sudo sha256sum /volume1/piano-ci-admin/bootstrap.py /volume1/piano-ci-admin/activate-release.py
   ```

2. Install the checksum-pinned ARM64 GitHub CLI. Substitute the independently
   verified SHA-256 for the activator. Use the installed Python 3.8 or newer
   executable if it is located outside `/usr/bin`.

   ```sh
   sudo /usr/bin/python3 /volume1/piano-ci-admin/bootstrap.py install --activator-sha256 ACTIVATOR_SHA256
   sudo /usr/bin/python3 /volume1/piano-ci-admin/bootstrap.py preflight /volume1/docker/player-piano player-piano
   ```

3. Wait for the first protected-main release. Run this verification-only check.
   It requires no Docker or Compose changes and reports the candidate commit after
   proving its provenance and checking the archive and Angular index.

   ```sh
   sudo /usr/bin/python3 /volume1/piano-ci-admin/activate-release.py --verify-only /volume1/docker/player-piano player-piano
   ```

## Cut over while the piano is idle

Keep the recurring task disabled until a real immutable release passes
verification-only mode. Quiesce library edits during the backup. Run migration
with the Compose SHA-256 printed by preflight:

```sh
sudo /usr/bin/python3 /volume1/piano-ci-admin/bootstrap.py migrate /volume1/docker/player-piano player-piano --compose-sha256 COMPOSE_SHA256
sudo /usr/bin/python3 /volume1/piano-ci-admin/activate-release.py /volume1/docker/player-piano player-piano
```

The bootstrap backs up Compose, the published UI, the library, and the running
backend image ID. It tags the existing backend image as
`player-piano-backend:active` and replaces only the backend build directive with
that local image name. The protected Compose snapshot is the updater's source
of truth. If you later make a deliberate Compose change, disable the task and
have the administrator reconcile and verify the protected snapshot before
reenabling updates. The project directory stays the base for relative bind
mounts, and the existing library, ESP32 port, NGINX configuration, and HTTPS
login stay in use.

For the calibration page, add these locations to the NAS NGINX server block.
The release updates the UI and backend image, so apply this configuration on
the NAS. Both locations inherit the existing login and proxy headers.

```nginx
location = /calibration {
    proxy_pass http://$piano_backend:3000;
}

location /calibration/ {
    proxy_pass http://$piano_backend:3000;
}
```

From the NAS project directory, validate and reload NGINX.

```sh
docker compose exec -T nginx nginx -t
docker compose exec -T nginx nginx -s reload
```

After a release with the calibration assets activates, open `/calibration`
over HTTPS and check that the page, stylesheet, panel script, and meter
worklet load. The existing `/api/` location already covers calibration API
requests.

After a successful activation, check the existing HTTPS site, the song library,
Socket.IO, and the ESP32. Then register a root-run **DSM → Control Panel → Task
Scheduler → Scheduled Task → User-defined script** every five minutes. Use this
command and keep task output for diagnostics:

```sh
/usr/bin/python3 /volume1/piano-ci-admin/activate-release.py /volume1/docker/player-piano player-piano
```

A failed verification leaves the current release running. The updater blocks
older releases, restores the previous backend and UI after failed activation,
and recovers interrupted activation from its journal. A failed activation is
not retried until a newer release is published. Stop the task for manual
rollback or before changing the protected configuration. Backend recreation
can interrupt playback, so schedule main merges between sessions.
