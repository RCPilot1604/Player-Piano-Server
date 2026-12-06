import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import time
import unittest
from unittest.mock import call, patch


spec = importlib.util.spec_from_file_location("activate_release", Path(__file__).with_name("activate-release.py"))
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)

RELEASE = "a" * 40 + "-100-1"
OLD_IMAGE = "sha256:" + "b" * 64
NEW_IMAGE = "player-piano-backend:" + "a" * 40
INDEX = b'<meta name="piano-http-url" content="same-origin"><meta name="piano-socket-url" content="same-origin">'


class ActivationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.site = self.root / "published"
        self.releases = self.site / "releases"
        self.releases.mkdir(parents=True)
        self.state = self.root / "last-release"
        self.journal = self.root / "activation.json"
        self.compose = ["docker", "compose"]
        # A NAS that has been offline must still be able to install this release.
        (self.root / "release.txt").write_text(f"{RELEASE}\n{int(time.time()) - 86_400}\n", encoding="ascii")
        self.site_archive = self.root / "site.tgz"
        self.write_site([("./index.html", INDEX), ("./media/theme.webp", b"image")])

    def write_site(self, entries):
        with tarfile.open(self.site_archive, "w:gz") as archive:
            for name, data in entries:
                member = tarfile.TarInfo(name)
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data))

    def docker(self, command, **_):
        if command[-2:] == ["config", "--images"]:
            return receiver.ACTIVE_IMAGE
        if command[-3:] == ["ps", "-q", "backend"]:
            return "old-container"
        if command[1] == "inspect":
            return OLD_IMAGE
        if command[1:3] == ["image", "inspect"]:
            return "linux/arm64"
        return ""

    def activate(self):
        receiver.activate(RELEASE, self.root, self.root, self.state, self.journal, self.compose)

    def test_rejects_paths_outside_the_browser_file_allowlist(self):
        for name in ("../escape.js", "assets/.env", "config.php", "/absolute.js"):
            with self.subTest(name=name):
                self.write_site([(name, b"unsafe")])
                with self.assertRaises(ValueError):
                    receiver.unpack_site(self.site_archive, self.site)

    @patch.object(receiver, "replace_link")
    @patch.object(receiver, "start_backend")
    def test_publishes_ui_after_new_backend_is_healthy(self, start, link):
        def during_start(_image, _compose):
            self.assertTrue(self.journal.is_file())
            link.assert_not_called()

        start.side_effect = during_start
        with patch.object(receiver, "run", side_effect=self.docker):
            self.activate()
        start.assert_called_once_with(NEW_IMAGE, self.compose)
        link.assert_has_calls([
            call(self.site / "previous", "releases/bootstrap"),
            call(self.site / "current", f"releases/{RELEASE}"),
        ])
        self.assertEqual((self.releases / RELEASE / "index.html").read_bytes(), INDEX)
        self.assertEqual(receiver.last_release(self.state), RELEASE)
        self.assertFalse(self.journal.exists())

    @patch.object(receiver, "replace_link")
    @patch.object(receiver, "start_backend")
    def test_rolls_back_when_new_backend_fails_health_check(self, start, link):
        start.side_effect = [RuntimeError("failed health check"), None]
        with patch.object(receiver, "run", side_effect=self.docker):
            with self.assertRaisesRegex(RuntimeError, "failed health check"):
                self.activate()
        self.assertEqual(start.call_args_list, [call(NEW_IMAGE, self.compose), call(OLD_IMAGE, self.compose)])
        self.assertEqual(link.call_args_list, [call(self.site / "current", None), call(self.site / "previous", None)])
        self.assertFalse(self.state.exists())
        self.assertFalse(self.journal.exists())

    @patch.object(receiver, "replace_link")
    @patch.object(receiver, "start_backend")
    def test_recovers_an_interrupted_activation_without_reverting_a_committed_release(self, start, link):
        transition = {"release": RELEASE, "image": OLD_IMAGE, "current": "releases/bootstrap", "previous": None}
        self.journal.write_text(json.dumps(transition), encoding="ascii")
        self.assertEqual(receiver.recover_activation(self.journal, self.state, self.site, self.compose), (RELEASE, False))
        start.assert_called_once_with(OLD_IMAGE, self.compose)
        link.assert_has_calls([
            call(self.site / "current", "releases/bootstrap"),
            call(self.site / "previous", None),
        ])

        start.reset_mock()
        link.reset_mock()
        self.state.write_text(RELEASE, encoding="ascii")
        self.assertEqual(receiver.recover_activation(self.journal, self.state, self.site, self.compose), (RELEASE, True))
        start.assert_not_called()
        link.assert_not_called()

    @patch.object(receiver, "run")
    def test_rejects_a_release_older_than_the_active_one(self, run):
        self.state.write_text("c" * 40 + "-101-1", encoding="ascii")
        with self.assertRaisesRegex(ValueError, "newer release"):
            self.activate()
        run.assert_not_called()

    @patch.object(receiver, "run")
    def test_rejects_a_bundle_whose_inner_id_disagrees_with_the_release(self, run):
        (self.root / "release.txt").write_text(f"{'c' * 40}-100-1\n{int(time.time())}\n", encoding="ascii")
        with self.assertRaises(ValueError):
            self.activate()
        run.assert_not_called()


class PullTests(unittest.TestCase):
    commit = "d" * 40

    @staticmethod
    def entry(number, attempt=1, commit="d" * 40):
        return {
            "tag_name": f"synology-{number}-{attempt}-{commit}",
            "draft": False,
            "prerelease": False,
            "immutable": True,
            "assets": [
                {"name": "release.tar", "size": 100, "state": "uploaded"},
                {"name": "release.sigstore.jsonl", "size": 100, "state": "uploaded"},
            ],
        }

    def test_selects_by_numeric_run_and_attempt(self):
        draft = dict(self.entry(101), draft=True)
        prerelease = dict(self.entry(102), prerelease=True)
        unrelated = dict(self.entry(103), tag_name="v1.0.0")
        candidate = receiver.select_release([
            self.entry(9), self.entry(10, 2), self.entry(10, 11), draft, prerelease, unrelated,
        ])
        self.assertEqual(candidate.release_id, f"{self.commit}-10-11")
        self.assertEqual(candidate.commit, self.commit)

    def test_rejects_an_invalid_newest_release_without_falling_back(self):
        for defect in ("mutable", "oversized", "duplicate", "incomplete"):
            newest = self.entry(11)
            if defect == "mutable":
                newest["immutable"] = False
            elif defect == "oversized":
                newest["assets"][0]["size"] = 10**12
            elif defect == "duplicate":
                newest["assets"].append(newest["assets"][0].copy())
            else:
                newest["assets"][1]["state"] = "new"
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                receiver.select_release([self.entry(10), newest])

    def test_allows_only_github_asset_hosts_over_https(self):
        hosts = {"release-assets.githubusercontent.com"}
        self.assertEqual(
            receiver.https_host("https://release-assets.githubusercontent.com/example", hosts),
            "release-assets.githubusercontent.com",
        )
        for url in (
            "http://release-assets.githubusercontent.com/example",
            "https://release-assets.githubusercontent.com.example.invalid/example",
            "https://someone@release-assets.githubusercontent.com/example",
            "https://release-assets.githubusercontent.com:8080/example",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                receiver.https_host(url, hosts)

    def test_rejects_truncated_or_oversized_asset_responses(self):
        for payload in (b"x", b"long"):
            response = io.BytesIO(payload)
            response.headers = {}
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                receiver.transfer(response, io.BytesIO(), 2, 10, expected=2)

    @patch.object(receiver, "unpack_site")
    @patch.object(receiver, "verify_manifest")
    @patch.object(receiver, "unpack_release")
    @patch.object(receiver, "verify_provenance")
    @patch.object(receiver, "download_assets")
    @patch.object(receiver, "verify_candidate_ref")
    @patch.object(receiver, "discover_release")
    @patch.object(receiver, "require_trusted")
    @patch.object(receiver, "compose_command")
    def test_verification_only_never_starts_docker_or_writes_state(
        self, compose, trusted, discover, ref, download, verify, unpack, manifest, site
    ):
        candidate = receiver.select_release([self.entry(11)])
        discover.return_value = candidate
        with tempfile.TemporaryDirectory() as folder, patch("builtins.print"):
            admin = Path(folder)
            receiver.poll(admin / "project", "player-piano", admin, verify_only=True)
            self.assertEqual(list(admin.iterdir()), [])
        compose.assert_not_called()
        trusted.assert_called()
        ref.assert_called_once()
        download.assert_called_once()
        verify.assert_called_once()
        unpack.assert_called_once()
        manifest.assert_called_once()
        site.assert_called_once()

    @patch.object(receiver, "unpack_release")
    @patch.object(receiver, "verify_provenance", side_effect=ValueError("bad provenance"))
    @patch.object(receiver, "download_assets")
    @patch.object(receiver, "verify_candidate_ref")
    @patch.object(receiver, "discover_release")
    @patch.object(receiver, "require_trusted")
    @patch.object(receiver, "compose_command")
    def test_provenance_failure_prevents_unpacking_and_docker(
        self, compose, trusted, discover, ref, download, verify, unpack
    ):
        discover.return_value = receiver.select_release([self.entry(11)])
        with tempfile.TemporaryDirectory() as folder:
            admin = Path(folder)
            with self.assertRaisesRegex(ValueError, "bad provenance"):
                receiver.poll(admin / "project", "player-piano", admin)
            self.assertEqual(list(admin.iterdir()), [])
        compose.assert_not_called()
        unpack.assert_not_called()

    @patch.object(receiver.subprocess, "run")
    def test_provenance_verifies_material_identity_and_binds_repository_id(self, run):
        certificate = {"sourceRepositoryIdentifier": "895433658"}
        result = [{"verificationResult": {"signature": {"certificate": certificate}}}]
        run.return_value.stdout = json.dumps(result)
        with tempfile.TemporaryDirectory() as folder:
            work = Path(folder)
            receiver.verify_provenance(work, self.commit, work / "gh")
            args = run.call_args.args[0]
            self.assertIn("https://token.actions.githubusercontent.com", args)
            self.assertIn("https://github.com/RCPilot1604/Player-Piano-Server/.github/workflows/synology.yml@refs/heads/main", args)
            self.assertIn("refs/heads/main", args)
            self.assertIn(self.commit, args)
            self.assertIn("--deny-self-hosted-runners", args)
            certificate["sourceRepositoryIdentifier"] = "123"
            run.return_value.stdout = json.dumps(result)
            with self.assertRaises(ValueError):
                receiver.verify_provenance(work, self.commit, work / "gh")
