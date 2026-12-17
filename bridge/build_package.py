"""Generate extension PNG icons and package firefox-ext/ into a clean .zip for AMO signing."""

import json
import struct
import zipfile
import zlib
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
EXT_DIR = BASE_DIR / "firefox-ext"
ICONS_DIR = EXT_DIR / "icons"
DIST_DIR = BASE_DIR / "dist"


def make_png(size: int) -> bytes:
    """Create a simple, crisp rounded-badge PNG icon using pure Python stdlib."""
    rows = []
    cx = (size - 1) / 2.0
    cy = (size - 1) / 2.0
    radius = size * 0.44

    for y in range(size):
        row = bytearray([0])  # Filter type 0 (None)
        for x in range(size):
            dx = x - cx
            dy = y - cy
            dist = (dx * dx + dy * dy) ** 0.5

            if dist > radius:
                # Transparent outside circle
                row.extend((0, 0, 0, 0))
            elif dist > radius - max(1.5, size * 0.05):
                # Crisp cyan/teal border ring
                row.extend((56, 189, 248, 255))
            else:
                # Dark slate interior with a 4-point star/sparkle in the center
                nx = abs(dx) / (size * 0.28)
                ny = abs(dy) / (size * 0.28)
                in_sparkle = (nx ** 0.55 + ny ** 0.55) <= 1.0
                if in_sparkle:
                    row.extend((96, 165, 250, 255))
                else:
                    row.extend((17, 24, 39, 255))
        rows.append(bytes(row))

    raw_data = b"".join(rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_data, level=9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def build_zip() -> Path:
    """Generate PNG icons and create a clean AMO-ready archive in dist/."""
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    (ICONS_DIR / "icon-48.png").write_bytes(make_png(48))
    (ICONS_DIR / "icon-96.png").write_bytes(make_png(96))

    manifest = json.loads((EXT_DIR / "manifest.json").read_text(encoding="utf-8"))
    version = manifest.get("version", "1.0.0")
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_zip = DIST_DIR / f"gemini-web-bridge-{version}.zip"

    allowed_files = []
    for path in sorted(EXT_DIR.rglob("*")):
        if path.is_file() and not path.name.startswith("."):
            allowed_files.append(path)

    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in allowed_files:
            arcname = file_path.relative_to(EXT_DIR).as_posix()
            zf.write(file_path, arcname)

    return out_zip


if __name__ == "__main__":
    package_path = build_zip()
    print(f"Built extension package: {package_path}")
