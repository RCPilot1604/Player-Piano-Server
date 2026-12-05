from pathlib import Path
import re
import sys

root = Path(sys.argv[1])
directory = re.compile(r"[A-Za-z0-9_-]+")
asset = re.compile(r"[A-Za-z0-9_-]+\.(js|css|ico|png|webp|jpg|jpeg|woff|woff2)")

for entry in root.rglob("*"):
    name = entry.relative_to(root)
    if entry.is_symlink():
        raise SystemExit("Browser output contains a symbolic link.")
    if entry.is_dir() and directory.fullmatch(entry.name):
        continue
    if entry.is_file() and (str(name) == "index.html" or asset.fullmatch(entry.name)):
        continue
    raise SystemExit(f"Unexpected browser output entry: {name}")

if not (root / "index.html").is_file():
    raise SystemExit("Browser output has no index.html.")
