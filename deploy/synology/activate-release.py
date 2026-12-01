#!/usr/bin/env python3
"""Pull and activate a verified Player Piano release from GitHub."""

import argparse
from email.utils import parsedate_to_datetime
from http.client import HTTPException
import io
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
from typing import NamedTuple
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request

MIB = 1024 * 1024
RELEASE = re.compile(r"([0-9a-f]{40})-([1-9][0-9]{0,15})-([1-9][0-9]{0,8})")
TAG = re.compile(r"synology-([1-9][0-9]{0,15})-([1-9][0-9]{0,8})-([0-9a-f]{40})")
REPOSITORY = "RCPilot1604/Player-Piano-Server"
REPOSITORY_ID = "895433658"
API = f"https://api.github.com/repos/{REPOSITORY}"
SIGNER = f"https://github.com/{REPOSITORY}/.github/workflows/synology.yml@refs/heads/main"
ASSET_HOSTS = frozenset({"release-assets.githubusercontent.com", "objects.githubusercontent.com"})
ASSET_LIMITS = {"release.tar": 350 * MIB, "release.sigstore.jsonl": 2 * MIB}
DIRECTORY = re.compile(r"[A-Za-z0-9_-]+")
ASSET = re.compile(r"[A-Za-z0-9_-]+\.(js|css|ico|png|webp|jpg|jpeg|woff|woff2)")
ACTIVE_IMAGE = "player-piano-backend:active"
PREVIOUS_IMAGE = "player-piano-backend:previous"


class Asset(NamedTuple):
    name: str
    size: int


class Candidate(NamedTuple):
    tag: str
    release_id: str
    commit: str
    assets: tuple


def https_host(url, hosts):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.hostname not in hosts or parsed.port not in (None, 443)
            or parsed.username is not None or parsed.password is not None or parsed.fragment):
        raise ValueError("Refused an unexpected GitHub download URL.")
    return parsed.hostname


class GitHubRedirects(HTTPRedirectHandler):
    max_redirections = 3

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        https_host(req.full_url, {"github.com", *ASSET_HOSTS})
        https_host(newurl, ASSET_HOSTS)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_release_url(opener, url, api=False):
    https_host(url, {"api.github.com"} if api else {"github.com"})
    headers = {"User-Agent": "Player-Piano-Synology", "Accept-Encoding": "identity"}
    if api:
        headers["Accept"] = "application/vnd.github+json"
    else:
        headers["Accept"] = "application/octet-stream"
    return opener.open(Request(url, headers=headers), timeout=20)


def transfer(response, output, maximum, seconds, expected=None):
    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
        raise ValueError("Unexpected GitHub response encoding.")
    length = response.headers.get("Content-Length")
    if length is not None:
        declared = int(length)
        if not 0 < declared <= maximum or (expected is not None and declared != expected):
            raise ValueError("Unexpected GitHub response length.")
    received = 0
    deadline = time.monotonic() + seconds
    while True:
        if time.monotonic() >= deadline:
            raise TimeoutError("GitHub response timed out.")
        data = response.read1(min(MIB, maximum - received + 1))
        if not data:
            break
        received += len(data)
        if received > maximum:
            raise ValueError("GitHub response exceeded its size limit.")
        output.write(data)
    if not received or (expected is not None and received != expected):
        raise ValueError("Incomplete GitHub response.")


def get_json(opener, path):
    with open_release_url(opener, API + path, api=True) as response:
        data = io.BytesIO()
        transfer(response, data, 8 * MIB, 45)
        return json.loads(data.getvalue()), response.headers.get("Link", "")


def select_release(entries):
    versions = {}
    for entry in entries:
        tag = entry.get("tag_name")
        matched = TAG.fullmatch(tag) if isinstance(tag, str) else None
        if not (matched and entry.get("draft") is False and entry.get("prerelease") is False):
            continue
        order = int(matched[1]), int(matched[2])
        if order in versions and versions[order][0] != tag:
            raise ValueError("Multiple Synology releases use the same release sequence.")
        versions[order] = (tag, matched[3], entry)
    if not versions:
        return None
    number, attempt = max(versions)
    tag, commit, entry = versions[number, attempt]
    if entry.get("immutable") is not True:
        raise ValueError("The newest Synology release is not immutable.")
    assets = entry.get("assets")
    if not isinstance(assets, list) or len(assets) != len(ASSET_LIMITS):
        raise ValueError("The newest Synology release has unexpected assets.")
    found = {}
    for asset in assets:
        if not isinstance(asset, dict):
            raise ValueError("Invalid Synology release asset metadata.")
        name, size = asset.get("name"), asset.get("size")
        if (not isinstance(name, str) or name not in ASSET_LIMITS or name in found
                or asset.get("state") != "uploaded" or type(size) is not int
                or not 0 < size <= ASSET_LIMITS[name]):
            raise ValueError("Invalid Synology release asset metadata.")
        found[name] = Asset(name, size)
    return Candidate(tag, f"{commit}-{number}-{attempt}", commit, tuple(found.values()))


def discover_release(opener):
    entries = []
    for page in range(1, 21):
        result, links = get_json(opener, f"/releases?per_page=100&page={page}")
        if not isinstance(result, list) or any(not isinstance(item, dict) for item in result):
            raise ValueError("Unexpected GitHub releases response.")
        entries.extend(result)
        if 'rel="next"' not in links:
            return select_release(entries)
    raise ValueError("GitHub releases exceeded the discovery page limit.")


def verify_candidate_ref(opener, candidate):
    ref = f"tags/{candidate.tag}"
    result, _ = get_json(opener, f"/git/ref/{ref}")
    if not isinstance(result, dict) or result.get("ref") != f"refs/{ref}":
        raise ValueError("GitHub did not return the expected release tag.")
    target = result.get("object")
    if not isinstance(target, dict) or target.get("type") != "commit" or target.get("sha") != candidate.commit:
        raise ValueError("GitHub release tag does not point to the expected commit.")


def download_assets(opener, candidate, work):
    url = f"https://github.com/{REPOSITORY}/releases/download/{candidate.tag}"
    for asset in candidate.assets:
        with open_release_url(opener, f"{url}/{asset.name}") as response, (work / asset.name).open("xb") as out:
            transfer(response, out, asset.size, 300, expected=asset.size)


def verify_provenance(work, commit, gh):
    command = [
        str(gh), "attestation", "verify", str(work / "release.tar"),
        "--bundle", str(work / "release.sigstore.jsonl"),
        "--repo", REPOSITORY, "--cert-identity", SIGNER,
        "--cert-oidc-issuer", "https://token.actions.githubusercontent.com",
        "--source-ref", "refs/heads/main", "--source-digest", commit,
        "--deny-self-hosted-runners", "--format", "json",
    ]
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(work),
        "GH_CONFIG_DIR": str(work / "gh-config"), "XDG_CACHE_HOME": str(work / "gh-cache"),
        "GH_HOST": "github.com", "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1",
    }
    try:
        result = subprocess.run(command, env=env, capture_output=True, text=True, check=True, timeout=120)
    except (OSError, subprocess.SubprocessError):
        raise ValueError("GitHub provenance verification failed.") from None
    try:
        records = json.loads(result.stdout)
        if not isinstance(records, list) or not records:
            raise ValueError
        for record in records:
            certificate = record["verificationResult"]["signature"]["certificate"]
            if str(certificate["sourceRepositoryIdentifier"]) != REPOSITORY_ID:
                raise ValueError
    except (TypeError, KeyError, ValueError):
        raise ValueError("GitHub provenance did not prove the expected repository identity.") from None


def retry_until(error):
    now = int(time.time())
    if isinstance(error, HTTPError):
        retry = error.headers.get("Retry-After", "")
        if retry.isascii() and retry.isdigit() and len(retry) < 12:
            return now + max(300, int(retry))
        if retry:
            try:
                return max(now + 300, int(parsedate_to_datetime(retry).timestamp()))
            except (ValueError, OverflowError):
                pass
        reset = error.headers.get("X-RateLimit-Reset", "")
        if error.headers.get("X-RateLimit-Remaining") == "0" and reset.isascii() and reset.isdigit():
            return max(now + 300, int(reset))
    return now + 300

HEALTHCHECK = """
(async () => {
  const api = await fetch('http://127.0.0.1:3000/api/crud', {signal: AbortSignal.timeout(1500)});
  if (!api.ok || !Array.isArray(await api.json())) process.exit(1);
  const ws = await fetch('http://127.0.0.1:1234/socket.io/?EIO=4&transport=polling', {signal: AbortSignal.timeout(1500)});
  if (!ws.ok || !(await ws.text()).startsWith('0{')) process.exit(1);
})().catch(() => process.exit(1));
"""


def run(command, timeout=90):
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/root",
        "DOCKER_HOST": "unix:///var/run/docker.sock",
    }
    return subprocess.check_output(
        command, env=env, stderr=subprocess.STDOUT, text=True, timeout=timeout
    ).strip()


def sync_directory(path):
    if os.name != "posix":
        return
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_text(path, content):
    fd, temp = tempfile.mkstemp(prefix=".piano-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as target:
            target.write(content)
            target.flush()
            os.fsync(target.fileno())
        os.replace(temp, path)
        sync_directory(path.parent)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def replace_link(path, target):
    if target is None:
        if path.is_symlink():
            path.unlink()
            sync_directory(path.parent)
        return

    with tempfile.TemporaryDirectory(prefix=".link-", dir=path.parent) as work:
        temp = Path(work) / "link"
        temp.symlink_to(target)
        os.replace(temp, path)
        sync_directory(path.parent)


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


def verify_manifest(release_id, work):
    sequence(release_id)
    metadata = (work / "release.txt").read_text(encoding="ascii").splitlines()
    if len(metadata) != 2 or metadata[0] != release_id:
        raise ValueError("The attested release ID does not match the GitHub tag.")
    if not re.fullmatch(r"[1-9][0-9]{0,11}", metadata[1]) or int(metadata[1]) > time.time() + 60:
        raise ValueError("The attested release has an invalid timestamp.")


def activate(release_id, work, project, state, journal, compose):
    verify_manifest(release_id, work)
    last = last_release(state)
    if release_id == last:
        return
    if last and sequence(release_id) <= sequence(last):
        raise ValueError("A newer release has already been activated.")

    site = project / "published"
    releases = site / "releases"
    current = site / "current"
    previous = site / "previous"
    if site.is_symlink() or releases.is_symlink() or not releases.is_dir():
        raise ValueError("The project must have a local published/releases directory.")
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
        sync_directory(releases)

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


def require_trusted(path, directory=False):
    info = path.lstat()
    expected_type = stat.S_ISDIR if directory else stat.S_ISREG
    if info.st_uid != 0 or info.st_mode & 0o022 or not expected_type(info.st_mode):
        raise ValueError(f"{path} must be root-owned and guarded against other writers.")


def compose_command(project, compose_project, admin):
    config = admin / "docker-compose.yml"
    require_trusted(config)
    compose = ["docker", "compose"]
    try:
        run(compose + ["version"])
    except (subprocess.CalledProcessError, FileNotFoundError):
        compose = ["docker-compose"]
        run(compose + ["version"])
    return compose + ["--project-directory", str(project), "--env-file", "/dev/null",
                      "-p", compose_project, "-f", str(config)]


def poll(project, compose_project, admin, verify_only=False):
    gh = admin / "bin" / "gh"
    require_trusted(gh.parent, directory=True)
    require_trusted(gh)
    state = admin / "last-release"
    attempted = admin / "attempted-release"
    journal = admin / "activation.json"
    not_before = admin / "retry-after"
    if not verify_only and journal.exists():
        compose = compose_command(project, compose_project, admin)
        release_id, committed = recover_activation(journal, state, project / "published", compose)
        if not committed:
            atomic_text(attempted, f"{release_id}\n")
        journal.unlink()
        print(f"{release_id}: recovered {'committed release' if committed else 'previous release'}", flush=True)

    if not verify_only and not_before.is_file() and int(not_before.read_text(encoding="ascii")) > time.time():
        return
    opener = build_opener(ProxyHandler({}), GitHubRedirects())
    try:
        candidate = discover_release(opener)
        if candidate is None:
            if verify_only:
                raise RuntimeError("No published Synology release was found to verify.")
            print("No published Synology release was found.", flush=True)
            return
        release_id = candidate.release_id
        if not verify_only:
            last = last_release(state)
            if last and sequence(release_id) <= sequence(last):
                print(f"{release_id}: no newer release to activate.", flush=True)
                return
            prior_attempt = last_release(attempted)
            if prior_attempt and sequence(release_id) <= sequence(prior_attempt):
                print(f"{release_id}: activation already attempted. A new release attempt is required.", flush=True)
                return

        with tempfile.TemporaryDirectory(prefix="release-", dir=admin) as folder:
            work = Path(folder)
            verify_candidate_ref(opener, candidate)
            download_assets(opener, candidate, work)
            verify_provenance(work, candidate.commit, gh)
            unpack_release(work / "release.tar", work)
            verify_manifest(release_id, work)
            if verify_only:
                site = work / "site"
                site.mkdir()
                unpack_site(work / "site.tgz", site)
                print(f"{release_id}: verified, activation was not requested.", flush=True)
                return

            compose = compose_command(project, compose_project, admin)
            atomic_text(attempted, f"{release_id}\n")
            activate(release_id, work, project, state, journal, compose)
            not_before.unlink(missing_ok=True)
            print(f"{release_id}: activated", flush=True)
    except (URLError, HTTPException, TimeoutError) as error:
        if not verify_only:
            atomic_text(not_before, f"{retry_until(error)}\n")
        raise RuntimeError("GitHub release transport failed. The installed release was retained.") from None


def main():
    import fcntl

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("project", type=Path)
    parser.add_argument("compose_project")
    args = parser.parse_args()

    if os.geteuid() != 0:
        raise SystemExit("Run the trusted NAS release task as root.")
    os.umask(0o022)
    admin = Path(__file__).resolve().parent
    try:
        require_trusted(admin, directory=True)
        require_trusted(Path(__file__).resolve())
        if args.verify_only:
            poll(args.project, args.compose_project, admin, verify_only=True)
            return
        with (admin / "deploy.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            poll(args.project.resolve(strict=True), args.compose_project, admin)
    except (OSError, subprocess.SubprocessError, tarfile.TarError, ValueError, RuntimeError) as error:
        raise SystemExit(f"Synology pull failed ({type(error).__name__}): {error}") from None


if __name__ == "__main__":
    main()
