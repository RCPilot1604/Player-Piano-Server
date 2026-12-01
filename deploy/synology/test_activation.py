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
        (self.root / "release.txt").write_text(f"{RELEASE}\n{int(time.time())}\n", encoding="ascii")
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
