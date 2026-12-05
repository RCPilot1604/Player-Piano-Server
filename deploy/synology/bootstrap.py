#!/usr/bin/env python3
"""Prepare the existing Synology Compose project for verified Player Piano pulls."""

import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile


ADMIN = Path("/volume1/piano-ci-admin")
ACTIVE_IMAGE = "player-piano-backend:active"
GH_VERSION = "2.106.0"
GH_ASSET = f"gh_{GH_VERSION}_linux_arm64"
GH_SHA256 = "5e8a0c51e1a8345f36bd0b8bb88604b6a5388df16f3ab3e3b9b6d794fa223a67"
MIB = 1024 * 1024
COMMAND_ENV = {
    "PATH": "/usr/local/bin:/usr/bin:/bin",
    "HOME": "/root",
    "LANG": "C",
    "DOCKER_HOST": "unix:///var/run/docker.sock",
    "GH_NO_UPDATE_NOTIFIER": "1",
    "GH_PROMPT_DISABLED": "1",
}


def run(command, timeout=30):
    try:
        return subprocess.check_output(
            [str(arg) for arg in command], text=True, timeout=timeout,
            env=COMMAND_ENV, stderr=subprocess.DEVNULL,
        ).strip()
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(f"{command[0]} command failed. Check the installed tool and project settings.") from error


def trusted_directory(path):
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("Use an absolute administrator path without symbolic links.")
    info = path.stat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        raise ValueError("The administrator directory must be root-owned and private (0700).")
    for parent in path.parents:
        info = parent.stat()
        if info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError("An administrator-directory parent is writable outside root.")


def regular_bytes(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
            raise ValueError(f"{path.name} must be a non-empty regular file within the size limit.")
        data = source.read(limit + 1)
        if len(data) != info.st_size:
            raise ValueError(f"{path.name} changed while being read.")
        return data


def verify_digest(data, expected, filename):
    actual = hashlib.sha256(data).hexdigest()
    if actual != expected:
        raise ValueError(f"SHA-256 mismatch for {filename}.")
    return actual


def write_atomic(path, source, mode, preserve=False):
    fd, name = tempfile.mkstemp(prefix=".piano-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as target:
            shutil.copyfileobj(source, target)
            target.flush()
            if preserve:
                original = path.stat()
                os.fchown(target.fileno(), original.st_uid, original.st_gid)
                shutil.copystat(path, name, follow_symlinks=False)
            else:
                os.fchmod(target.fileno(), mode)
            os.fsync(target.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def verify_gh(admin):
    gh = admin / "bin" / "gh"
    info = gh.lstat()
    if (gh.resolve() != gh or not stat.S_ISREG(info.st_mode)
            or info.st_uid != 0 or info.st_mode & 0o022):
        raise ValueError("The GitHub CLI must be a root-owned regular executable.")
    if not run([gh, "--version"]).splitlines()[0].startswith(f"gh version {GH_VERSION} "):
        raise ValueError("The installed GitHub CLI version does not match the bootstrap pin.")


def install(admin, activator_hash):
    source = Path(__file__).resolve().with_name("activate-release.py")
    activator = regular_bytes(source, MIB)
    verify_digest(activator, activator_hash, source.name)
    compile(activator, source.name, "exec")
    bin_dir = admin / "bin"
    bin_dir.mkdir(mode=0o700, exist_ok=True)
    trusted_directory(bin_dir)

    with tempfile.TemporaryDirectory(prefix="bootstrap-", dir=admin) as temp:
        download = Path(temp) / "gh.tar.gz"
        run([
            "curl", "--disable", "--fail", "--silent", "--show-error", "--location",
            "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "3",
            "--connect-timeout", "10", "--max-time", "120", "--max-filesize", str(25 * MIB),
            "--output", download, f"https://github.com/cli/cli/releases/download/v{GH_VERSION}/{GH_ASSET}.tar.gz",
        ], timeout=130)
        verify_digest(regular_bytes(download, 25 * MIB), GH_SHA256, "GitHub CLI archive")
        with tarfile.open(download, "r:gz") as archive:
            member = archive.getmember(f"{GH_ASSET}/bin/gh")
            if not member.isfile() or not 0 < member.size <= 80 * MIB:
                raise ValueError("The GitHub CLI archive has an unexpected executable.")
            with archive.extractfile(member) as executable:
                write_atomic(bin_dir / "gh", executable, 0o700)
    verify_gh(admin)
    write_atomic(admin / "activate-release.py", io.BytesIO(activator), 0o600)
    print(f"Installed verified activation code and GitHub CLI {GH_VERSION} in {admin}.")


def migrated_bytes(original):
    if any(re.search(rb"^\s*(include|extends|env_file):", line) or b"$" + b"{" in line
           for line in original.splitlines() if not line.lstrip().startswith(b"#")):
        raise ValueError("The bootstrap requires a self-contained, literal Compose configuration.")
    lines = original.splitlines(keepends=True)
    in_services = False
    in_backend = False
    candidates = []
    for index, line in enumerate(lines):
        content = line.rstrip(b"\r\n")
        if not content.strip() or content.lstrip().startswith(b"#"):
            continue
        if not content.startswith(b" "):
            in_services = bool(re.fullmatch(rb"services:[ \t]*(?:#.*)?", content))
            in_backend = False
        elif in_services and len(content) - len(content.lstrip(b" ")) <= 2:
            in_backend = bool(re.fullmatch(rb"  backend:[ \t]*(?:#.*)?", content))
        elif in_backend and re.match(rb"^    (?:build|image):", content):
            candidates.append(index)
    if len(candidates) != 1:
        raise ValueError("Expected exactly one build or image setting in services.backend.")
    index = candidates[0]
    if re.fullmatch(rb'''    image:[ \t]+(?:player-piano-backend:active|"player-piano-backend:active"|'player-piano-backend:active')[ \t]*(?:#[^\r\n]*)?\r?\n?''', lines[index]):
        return original
    match = re.fullmatch(rb'''    build:[ \t]+(?:\./server|"\./server"|'\./server')([ \t]*(?:#[^\r\n]*)?\r?\n?)''', lines[index])
    if not match:
        raise ValueError("Expected the existing backend build setting to be a single build: ./server line.")
    lines[index] = b"    image: player-piano-backend:active" + match[1]
    return b"".join(lines)


def running_image(project, project_name):
    ids = run([
        "docker", "ps", "--quiet", "--filter", f"label=com.docker.compose.project={project_name}",
        "--filter", "label=com.docker.compose.service=backend",
    ]).splitlines()
    if len(ids) != 1 or not re.fullmatch(r"[0-9a-f]{12,64}", ids[0]):
        raise ValueError("Expected exactly one running backend service for this Compose project.")
    inspected = json.loads(run(["docker", "inspect", ids[0]]))[0]
    labels = inspected["Config"]["Labels"]
    if (Path(labels.get("com.docker.compose.project.working_dir", "")).resolve() != project
            or Path(labels.get("com.docker.compose.project.config_files", "")).resolve()
            != project / "docker-compose.yml"):
        raise ValueError("The running container's Compose labels do not match this project path and file.")
    if not any(mount.get("Type") == "bind" and mount.get("Destination") == "/data"
               and Path(mount["Source"]).resolve() == project / "data"
               for mount in inspected["Mounts"]):
        raise ValueError("The running backend does not use this project's library bind mount.")
    image = inspected["Image"]
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", image):
        raise ValueError("Could not identify the running backend image.")
    return image


def preflight(admin, project, project_name):
    if not project.is_absolute() or project.resolve() != project:
        raise ValueError("Use the absolute live Compose project path without symbolic links.")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project_name):
        raise ValueError("Use the exact Compose project name.")
    if any(not (project / child).is_dir() or (project / child).is_symlink()
           for child in ("published", "published/releases", "data")):
        raise ValueError("Expected direct data and published/releases directories.")
    if not any((project / "published" / release / "index.html").is_file()
               for release in ("current", "releases/bootstrap")):
        raise ValueError("Could not find the existing published UI.")
    verify_gh(admin)
    compose_path = project / "docker-compose.yml"
    original = regular_bytes(compose_path, MIB)
    return original, migrated_bytes(original), running_image(project, project_name)


def validate_compose(admin, project, project_name, original, migrated):
    compose = ["docker", "compose"]
    try:
        run(compose + ["version"])
    except ValueError:
        compose = ["docker-compose"]
        run(compose + ["version"])
    prefix = compose + ["--project-directory", project, "--env-file", "/dev/null", "-p", project_name]
    with tempfile.TemporaryDirectory(prefix="compose-", dir=admin) as temp:
        rendered = []
        for name, content in (("before.yml", original), ("after.yml", migrated)):
            source = Path(temp) / name
            source.write_bytes(content)
            rendered.append(json.loads(run(prefix + ["-f", source, "config", "--format", "json"])))
    before, after = rendered
    old_backend, new_backend = (config["services"]["backend"] for config in rendered)
    if new_backend.get("image") != ACTIVE_IMAGE or "build" in new_backend:
        raise ValueError("Docker Compose did not render the intended backend image setting.")
    old_backend.pop("build", None)
    old_backend["image"] = ACTIVE_IMAGE
    if before != after:
        raise ValueError("The Compose migration would change more than the backend image.")


def migrate(admin, project, project_name, expected):
    original, updated, image = preflight(admin, project, project_name)
    compose_path = project / "docker-compose.yml"
    snapshot = admin / "docker-compose.yml"
    verify_digest(original, expected, compose_path.name)
    if snapshot.exists() or snapshot.is_symlink():
        if regular_bytes(snapshot, MIB) != updated:
            raise ValueError("The existing protected Compose snapshot differs. Review it before continuing.")
        if original == updated:
            print("The Compose project and its protected snapshot already use the active image.")
            return

    validate_compose(admin, project, project_name, original, updated)
    backups = admin / "backups"
    backups.mkdir(mode=0o700, exist_ok=True)
    trusted_directory(backups)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    backup = Path(tempfile.mkdtemp(prefix=f"before-pull-{timestamp}-", dir=backups))
    (backup / compose_path.name).write_bytes(original)
    (backup / "backend-image.txt").write_text(image + "\n", encoding="ascii")
    for child in ("data", "published"):
        shutil.copytree(project / child, backup / child, symlinks=True)
    print(f"Backed up the library, published UI, Compose file, and backend image ID in {backup}.")

    verify_digest(regular_bytes(compose_path, MIB), expected, compose_path.name)
    if running_image(project, project_name) != image:
        raise ValueError("The live backend changed during backup. Review the project before retrying.")
    try:
        existing_image = run(["docker", "image", "inspect", "--format", "{{.Id}}", ACTIVE_IMAGE])
    except ValueError:
        existing_image = None
    if existing_image is not None and existing_image != image:
        raise ValueError("The active image tag already points at another image.")
    run(["docker", "image", "tag", image, ACTIVE_IMAGE])
    write_atomic(snapshot, io.BytesIO(updated), 0o600)
    if original != updated:
        write_atomic(compose_path, io.BytesIO(updated), 0o644, preserve=True)
    print("The live Compose file and protected snapshot now use the active image. No container was restarted.")


def main():
    import fcntl

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--admin-dir", type=Path, default=ADMIN)
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("install").add_argument("--activator-sha256", required=True)
    for name in ("preflight", "migrate"):
        mode = modes.add_parser(name)
        mode.add_argument("project", type=Path)
        mode.add_argument("compose_project")
        if name == "migrate":
            mode.add_argument("--compose-sha256", required=True)
    args = parser.parse_args()
    if os.geteuid() != 0 or platform.machine().lower() not in ("aarch64", "arm64"):
        parser.error("Run this bootstrap as root on the Synology ARM64 NAS.")
    os.umask(0o077)
    try:
        trusted_directory(args.admin_dir)
        if args.mode == "preflight":
            original, _, image = preflight(args.admin_dir, args.project, args.compose_project)
            print(f"Compose SHA-256: {hashlib.sha256(original).hexdigest()}")
            print(f"Running image: {image}")
            print("Read-only preflight passed.")
            return
        lock_path = args.admin_dir / "deploy.lock"
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "r+b") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if args.mode == "install":
                install(args.admin_dir, args.activator_sha256)
            else:
                migrate(args.admin_dir, args.project, args.compose_project, args.compose_sha256)
    except (OSError, ValueError, KeyError, IndexError, tarfile.TarError) as error:
        parser.exit(1, f"Bootstrap stopped: {error}\n")


if __name__ == "__main__":
    main()
