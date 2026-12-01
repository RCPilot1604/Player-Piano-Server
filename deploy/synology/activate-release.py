#!/usr/bin/env python3
"""Activate a signed Player Piano release from the NAS WebDAV inbox."""

import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time

MIB = 1024 * 1024
RELEASE = re.compile(r"([0-9a-f]{40})-([1-9][0-9]{0,15})-([1-9][0-9]{0,8})")
DIRECTORY = re.compile(r"[A-Za-z0-9_-]+")
ASSET = re.compile(r"[A-Za-z0-9_-]+\.(js|css|ico|png|webp|jpg|jpeg|woff|woff2)")
ACTIVE_IMAGE = "player-piano-backend:active"
PREVIOUS_IMAGE = "player-piano-backend:previous"
MAX_AGE = 900

HEALTHCHECK = """
(async () => {
  const api = await fetch('http://127.0.0.1:3000/api/crud', {signal: AbortSignal.timeout(1500)});
  if (!api.ok || !Array.isArray(await api.json())) process.exit(1);
  const ws = await fetch('http://127.0.0.1:1234/socket.io/?EIO=4&transport=polling', {signal: AbortSignal.timeout(1500)});
  if (!ws.ok || !(await ws.text()).startsWith('0{')) process.exit(1);
})().catch(() => process.exit(1));
"""


def run(command, timeout=90):
    return subprocess.check_output(
        command, stderr=subprocess.STDOUT, text=True, timeout=timeout
    ).strip()


def atomic_text(path, content):
    fd, temp = tempfile.mkstemp(prefix=".piano-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as target:
            target.write(content)
            target.flush()
            os.fsync(target.fileno())
        os.chmod(temp, 0o644)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def replace_link(path, target):
    if target is None:
        if path.is_symlink():
            path.unlink()
        return

    with tempfile.TemporaryDirectory(prefix=".link-", dir=path.parent) as work:
        temp = Path(work) / "link"
        temp.symlink_to(target)
        os.replace(temp, path)


def local_copy(source, destination, maximum):
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as original:
        info = os.fstat(original.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= maximum:
            raise ValueError("Upload is not a regular file within the size limit.")
        with destination.open("xb") as output:
            remaining = info.st_size
            while remaining:
                chunk = original.read(min(remaining, MIB))
                if not chunk:
                    raise ValueError("Upload changed while being read.")
                output.write(chunk)
                remaining -= len(chunk)
            if original.read(1):
                raise ValueError("Upload grew while being read.")


def unpack_release(archive, work):
    limits = {"release.txt": 256, "site.tgz": 25 * MIB, "backend.tgz": 300 * MIB}
    found = set()
    with tarfile.open(archive, "r:") as tar:
        for entry in tar:
            name = entry.name
            if (name not in limits or name in found or not entry.isfile()
                    or not 0 < entry.size <= limits[name]):
                raise ValueError("Unexpected release archive member.")
            with tar.extractfile(entry) as source, (work / name).open("xb") as output:
                shutil.copyfileobj(source, output)
            found.add(name)
    if found != set(limits):
        raise ValueError("Incomplete release archive.")


def unpack_site(archive, target):
    seen = set()
    size = 0
    with tarfile.open(archive, "r:gz") as tar:
        for entry in tar:
            path = PurePosixPath(entry.name)
            if not path.parts and entry.isdir():
                continue
            if path.is_absolute() or not path.parts or ".." in path.parts or path in seen:
                raise ValueError("Invalid browser output path.")
            seen.add(path)
            if len(seen) > 5000:
                raise ValueError("Browser output contains too many entries.")
            folders = path.parts if entry.isdir() else path.parts[:-1]
            if any(not DIRECTORY.fullmatch(name) for name in folders):
                raise ValueError("Unexpected browser output directory.")
            output = target.joinpath(*path.parts)
            if entry.isdir():
                output.mkdir(mode=0o755, parents=True, exist_ok=True)
                continue
            if not entry.isfile() or (str(path) != "index.html" and not ASSET.fullmatch(path.name)):
                raise ValueError("Unexpected browser output file.")
            size += entry.size
            if size > 100 * MIB:
                raise ValueError("Browser output exceeds the extraction limit.")
            output.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            with tar.extractfile(entry) as source, output.open("xb") as destination:
                shutil.copyfileobj(source, destination)
    index = (target / "index.html").read_text(encoding="utf-8")
    for kind in ("http", "socket"):
        if f'name="piano-{kind}-url" content="same-origin"' not in index:
            raise ValueError("Browser output is missing a same-origin setting.")


def start_backend(image, compose):
    run(["docker", "image", "tag", image, ACTIVE_IMAGE])
    run(compose + ["up", "-d", "--no-build", "--pull", "never",
                   "--no-deps", "--force-recreate", "backend"])
    for _ in range(20):
        try:
            run(compose + ["exec", "-T", "backend", "node", "-e", HEALTHCHECK], timeout=7)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            time.sleep(2)
    raise RuntimeError("Backend HTTP or Socket.IO health check failed.")


def sequence(release_id):
    matched = RELEASE.fullmatch(release_id)
    if not matched:
        raise ValueError("Invalid release ID.")
    return int(matched[2]), int(matched[3])


def last_release(state):
    return state.read_text(encoding="ascii").strip() if state.is_file() else None


def recover_activation(journal, state, site, compose):
    transition = json.loads(journal.read_text(encoding="ascii"))
    release_id = transition["release"]
    sequence(release_id)
    committed = last_release(state) == release_id
    if not committed:
        replace_link(site / "current", transition["current"])
        replace_link(site / "previous", transition["previous"])
        start_backend(transition["image"], compose)
    return release_id, committed


def finish_release(inbox, receipts, release_id, succeeded):
    outcome = f"ok {release_id}\n" if succeeded else "failed\n"
    atomic_text(receipts / f"{release_id}.txt", outcome)
    for extension in ("sig", "tar"):
        (inbox / f"{release_id}.{extension}").unlink(missing_ok=True)


def activate(release_id, work, project, state, journal, compose):
    metadata = (work / "release.txt").read_text(encoding="ascii").splitlines()
    if len(metadata) != 2 or metadata[0] != release_id:
        raise ValueError("The signed release ID does not match the upload.")
    last = last_release(state)
    if release_id == last:
        return
    if last and sequence(release_id) <= sequence(last):
        raise ValueError("A newer release has already been activated.")
    if not -60 <= time.time() - int(metadata[1]) <= MAX_AGE:
        raise ValueError("The signed release is stale or has an invalid timestamp.")

    site = project / "published"
    releases = site / "releases"
    current = site / "current"
    previous = site / "previous"
    if (current.exists() and not current.is_symlink()
            or previous.exists() and not previous.is_symlink()):
        raise ValueError("Release pointers must be symbolic links.")
    old_ui = os.readlink(current) if current.is_symlink() else None
    old_previous = os.readlink(previous) if previous.is_symlink() else None
    new_image = "player-piano-backend:" + release_id.split("-")[0]
    if ACTIVE_IMAGE not in run(compose + ["config", "--images"]).splitlines():
        raise RuntimeError("Set the NAS Compose backend image to player-piano-backend:active.")
    container = run(compose + ["ps", "-q", "backend"])
    if not container:
        raise RuntimeError("Start the existing backend before enabling automatic releases.")
    old_image = run(["docker", "inspect", "--format", "{{.Image}}", container])
    run(["docker", "image", "tag", old_image, PREVIOUS_IMAGE])

    with tempfile.TemporaryDirectory(prefix=".build-", dir=releases) as folder:
        new_site = Path(folder)
        unpack_site(work / "site.tgz", new_site)
        run(["docker", "image", "load", "--input", str(work / "backend.tgz")], timeout=180)
        platform = run(["docker", "image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", new_image])
        if platform != "linux/arm64":
            raise ValueError("The backend image is not linux/arm64.")
        new_site.chmod(0o755)
        new_site.rename(releases / release_id)

    atomic_text(journal, json.dumps({
        "release": release_id, "image": old_image, "current": old_ui, "previous": old_previous
    }) + "\n")
    try:
        start_backend(new_image, compose)
        replace_link(previous, old_ui or "releases/bootstrap")
        replace_link(current, f"releases/{release_id}")
        atomic_text(state, release_id + "\n")
    except Exception:
        recover_activation(journal, state, site, compose)
        journal.unlink()
        raise
    journal.unlink()


def main():
    import fcntl

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("staging", type=Path)
    parser.add_argument("compose_project")
    args = parser.parse_args()

    os.umask(0o022)
    admin = Path(__file__).resolve().parent
    receipt_dir = args.staging / "status"
    inbox = args.staging / "inbox"
    key = admin / "release.pub"
    state = admin / "last-release"
    journal = admin / "activation.json"
    if not key.is_file() or not receipt_dir.is_dir() or not inbox.is_dir():
        raise SystemExit("Install the trusted public key and create the WebDAV inbox and status directories.")

    with (admin / "deploy.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return

        pending = [marker for marker in inbox.glob("*.sig") if RELEASE.fullmatch(marker.stem)]
        if not pending and not journal.exists():
            return
        docker_compose = ["docker", "compose"]
        try:
            run(docker_compose + ["version"])
        except (subprocess.CalledProcessError, FileNotFoundError):
            docker_compose = ["docker-compose"]
            run(docker_compose + ["version"])

        compose = docker_compose + ["--project-directory", str(args.project), "-p", args.compose_project,
                                    "-f", str(args.project / "docker-compose.yml")]
        failed = False
        if journal.exists():
            release_id, committed = recover_activation(journal, state, args.project / "published", compose)
            finish_release(inbox, receipt_dir, release_id, committed)
            journal.unlink()
            failed = not committed
            print(f"{release_id}: recovered {'committed release' if committed else 'previous release'}", flush=True)

        for marker in sorted(pending, key=lambda p: sequence(p.stem), reverse=True):
            release_id = marker.stem
            archive = inbox / f"{release_id}.tar"
            receipt = receipt_dir / f"{release_id}.txt"
            if receipt.exists() or not archive.exists():
                continue

            try:
                with tempfile.TemporaryDirectory(prefix="release-", dir=admin) as folder:
                    work = Path(folder)
                    local_copy(archive, work / "release.tar", 350 * MIB)
                    local_copy(marker, work / "release.sig", 4096)
                    run(["openssl", "dgst", "-sha256", "-verify", str(key), "-signature",
                         str(work / "release.sig"), str(work / "release.tar")])
                    unpack_release(work / "release.tar", work)
                    activate(release_id, work, args.project, state, journal, compose)
            except (OSError, subprocess.SubprocessError, tarfile.TarError, ValueError, RuntimeError) as error:
                failed = True
                print(f"{release_id}: rejected ({type(error).__name__}): {error}", flush=True)
                if journal.exists():
                    raise RuntimeError("The next task run must finish recovering the interrupted deployment.") from error
                finish_release(inbox, receipt_dir, release_id, False)
            else:
                print(f"{release_id}: activated", flush=True)
                finish_release(inbox, receipt_dir, release_id, True)

        if failed:
            raise SystemExit(1)


if __name__ == "__main__":
    main()
