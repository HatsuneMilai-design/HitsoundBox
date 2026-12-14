#!/usr/bin/env python3
"""
Deterministic generator for HitsoundBox ComboNumerals-Bold BMFont v3 atlas.
Uses Nunito Bold (SIL OFL 1.1) rendered at 8x supersampling (SSAA) for smooth
curves, optical stroke joins, and crisp anti-aliased edges.
"""

from __future__ import annotations

import hashlib
import os
import struct
import zlib
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
FONT_PATH = ROOT / "scripts" / "fonts" / "Nunito-Bold.ttf"

SCALE_W = 512
SCALE_H = 256
CELL_W = 96
CELL_H = 96
MARGIN_X = 16
MARGIN_Y = 16
FONT_SIZE = 100
LINE_HEIGHT = 100
BASE = 82
PAGE_NAME = "ComboNumerals-Bold_0.png"

SSAA = 8
RENDER_SIZE = FONT_SIZE * SSAA
FONT_WEIGHT = 700  # Bold

# Place origin inside each 96x96 cell so there is generous transparent margin on all sides.
CELL_ORIGIN_X = 18
CELL_BASELINE_Y = 78

# Proportional advance adjustments (relative to raw tabular 60px advance)
# Keeps single digits centered and multi-digit combos compact & readable.
ADVANCE_BY_DIGIT = {
    "0": 58,
    "1": 54,
    "2": 58,
    "3": 58,
    "4": 60,
    "5": 58,
    "6": 58,
    "7": 57,
    "8": 59,
    "9": 58,
}

# Fine horizontal optical shift (in 1x px) applied when placing each glyph in its advance box.
XOFFSET_ADJUST = {
    "0": -1,
    "1": -6,
    "2": -1,
    "3": 0,
    "4": -1,
    "5": -2,
    "6": -1,
    "7": -1,
    "8": -1,
    "9": 0,
}

# Optical kerning pairs (first, second, amount in 1x px) for common 2-digit combos.
KERNING_PAIRS = [
    ("1", "1", -2),
    ("1", "2", -1),
    ("1", "4", -2),
    ("1", "7", -2),
    ("2", "1", -1),
    ("2", "4", -1),
    ("2", "7", -1),
    ("3", "7", -1),
    ("4", "1", -1),
    ("4", "7", -2),
    ("5", "7", -1),
    ("6", "7", -1),
    ("7", "0", -2),
    ("7", "1", -2),
    ("7", "2", -2),
    ("7", "3", -1),
    ("7", "4", -4),
    ("7", "5", -2),
    ("7", "6", -3),
    ("7", "8", -2),
    ("7", "9", -1),
    ("8", "7", -1),
    ("9", "4", -1),
    ("9", "7", -1),
]


def render_atlas() -> tuple[bytes, list[dict[str, int]]]:
    if not FONT_PATH.exists():
        raise FileNotFoundError(f"Missing font file: {FONT_PATH}")

    font = ImageFont.truetype(str(FONT_PATH), RENDER_SIZE)
    try:
        font.set_variation_by_axes([FONT_WEIGHT])
    except Exception:
        pass

    atlas_alpha = Image.new("L", (SCALE_W, SCALE_H), 0)
    char_records: list[dict[str, int]] = []
    digits = "0123456789"

    for idx, digit in enumerate(digits):
        col = idx % 5
        row = idx // 5
        cell_x = MARGIN_X + col * CELL_W
        cell_y = MARGIN_Y + row * CELL_H

        # Render glyph into an 8x supersampled grayscale mask
        hi_w = CELL_W * SSAA
        hi_h = CELL_H * SSAA
        hi_img = Image.new("L", (hi_w, hi_h), 0)
        draw = ImageDraw.Draw(hi_img)
        draw.text(
            (CELL_ORIGIN_X * SSAA, CELL_BASELINE_Y * SSAA),
            digit,
            font=font,
            fill=255,
            anchor="ls",
        )

        # Downsample with Lanczos for crisp, artifact-free curves and smooth AA
        lo_img = hi_img.resize((CELL_W, CELL_H), Image.Resampling.LANCZOS)
        bbox = lo_img.getbbox()
        if bbox is None:
            raise RuntimeError(f"Empty glyph rendered for '{digit}'")

        min_px, min_py, max_px_excl, max_py_excl = bbox
        tight_w = max_px_excl - min_px
        tight_h = max_py_excl - min_py
        tight_x = cell_x + min_px
        tight_y = cell_y + min_py

        atlas_alpha.paste(lo_img, (cell_x, cell_y))

        xoffset = (min_px - CELL_ORIGIN_X) + XOFFSET_ADJUST[digit]
        yoffset = BASE + (min_py - CELL_BASELINE_Y)

        char_records.append(
            {
                "id": ord(digit),
                "x": tight_x,
                "y": tight_y,
                "w": tight_w,
                "h": tight_h,
                "xoffset": xoffset,
                "yoffset": yoffset,
                "xadvance": ADVANCE_BY_DIGIT[digit],
                "page": 0,
                "chnl": 15,
            }
        )

    # Pure white RGB (255, 255, 255) with rendered alpha so Canvas source-in tinting is spotless
    white = Image.new("L", (SCALE_W, SCALE_H), 255)
    rgba = Image.merge("RGBA", (white, white, white, atlas_alpha))

    # Deterministic PNG encoding (no timestamps/metadata)
    raw_rows = bytearray()
    rgba_bytes = rgba.tobytes()
    stride = SCALE_W * 4
    for y in range(SCALE_H):
        raw_rows.append(0)  # filter None
        start = y * stride
        raw_rows.extend(rgba_bytes[start : start + stride])

    png_bytes = encode_png(SCALE_W, SCALE_H, bytes(raw_rows))
    return png_bytes, char_records


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_png(width: int, height: int, raw_scanlines: bytes) -> bytes:
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(raw_scanlines, level=9)
    return sig + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")


def bmf_block(block_type: int, payload: bytes) -> bytes:
    return struct.pack("<BI", block_type, len(payload)) + payload


def encode_bmfont_bin(char_records: list[dict[str, int]]) -> bytes:
    font_name = b"HitsoundBox Combo Numerals\x00"
    info = struct.pack("<hBBHBBBBBBBB", FONT_SIZE, 0, 0, 100, 1, 0, 0, 0, 0, 0, 0, 0) + font_name
    common = struct.pack("<HHHHHBBBBB", LINE_HEIGHT, BASE, SCALE_W, SCALE_H, 1, 0, 0, 0, 0, 0)
    pages = PAGE_NAME.encode("latin1") + b"\x00"

    chars_buf = bytearray()
    for c in char_records:
        chars_buf.extend(
            struct.pack(
                "<IHHHHhhhBB",
                c["id"],
                c["x"],
                c["y"],
                c["w"],
                c["h"],
                c["xoffset"],
                c["yoffset"],
                c["xadvance"],
                c["page"],
                c["chnl"],
            )
        )

    kern_buf = bytearray()
    for a, b, amt in KERNING_PAIRS:
        kern_buf.extend(struct.pack("<IIh", ord(a), ord(b), amt))

    return (
        b"BMF\x03"
        + bmf_block(1, info)
        + bmf_block(2, common)
        + bmf_block(3, pages)
        + bmf_block(4, bytes(chars_buf))
        + bmf_block(5, bytes(kern_buf))
    )


def main() -> None:
    png_bytes, char_records = render_atlas()
    bin_bytes = encode_bmfont_bin(char_records)

    targets = [
        ROOT / "desktop" / "public" / "fonts" / "combo",
        ROOT / "web" / "public" / "fonts" / "combo",
    ]
    for target_dir in targets:
        target_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / PAGE_NAME).write_bytes(png_bytes)
        (target_dir / "ComboNumerals-Bold.bin").write_bytes(bin_bytes)
        print(
            f"Generated {target_dir}/ComboNumerals-Bold.{{bin,_0.png}} "
            f"({len(bin_bytes)}B / {len(png_bytes)}B)"
        )

    ttf_sha = hashlib.sha256(FONT_PATH.read_bytes()).hexdigest()
    bin_sha = hashlib.sha256(bin_bytes).hexdigest()
    png_sha = hashlib.sha256(png_bytes).hexdigest()
    print(f"SHA256 Nunito-Bold.ttf:       {ttf_sha}")
    print(f"SHA256 ComboNumerals-Bold.bin:{bin_sha}")
    print(f"SHA256 ComboNumerals-Bold_0.png:{png_sha}")
    print(
        "Char metrics:",
        ", ".join(
            f"{chr(c['id'])}:{c['w']}x{c['h']}@({c['x']},{c['y']}) off=({c['xoffset']},{c['yoffset']}) adv={c['xadvance']}"
            for c in char_records
        ),
    )


if __name__ == "__main__":
    main()
