import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("nas_bootstrap", Path(__file__).with_name("bootstrap.py"))
bootstrap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bootstrap)

COMPOSE = (
    b"services:\r\n"
    b"  backend:\r\n"
    b'    build: ./server # local build\r\n'
    b'    restart: "no"\r\n'
    b"    ports:\r\n"
    b'      - "192.0.2.10:1234:1234/tcp"\r\n'
    b"    volumes:\r\n"
    b"      - ./data:/data\r\n"
    b"  nginx:\r\n"
    b"    image: nginx\r\n"
    b"    volumes:\r\n"
    b"      - ./published:/srv/piano:ro\r\n"
)


class BootstrapTests(unittest.TestCase):
    def test_only_replaces_backend_build_preserving_line_endings_and_service_settings(self):
        updated = bootstrap.migrated_bytes(COMPOSE)
        self.assertEqual(updated, COMPOSE.replace(b"build: ./server", b"image: player-piano-backend:active"))
        self.assertEqual(bootstrap.migrated_bytes(updated), updated)

    def test_refuses_external_configuration_and_unknown_builds(self):
        for data in (
            COMPOSE.replace(b"./server", b"./elsewhere"),
            COMPOSE + b"include: another.yml\n",
            COMPOSE.replace(b"./data:/data", b"\x24{DATA}:/data"),
            COMPOSE.replace(b'    restart: "no"', b"    image: some-other-image"),
        ):
            with self.subTest(data=data), self.assertRaises(ValueError):
                bootstrap.migrated_bytes(data)
