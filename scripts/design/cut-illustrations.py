"""Cut the Gemini illustration sheets into transparent WebP files for the site.

    python3 -I scripts/design/cut-illustrations.py

The sheets are black line art and lime coins on an off-white (~#FBFBFB) ground. The ground is
removed by "unmultiplying" against that white, so line edges keep their anti-aliasing and the
white fills inside hands and frames become see-through, like the earlier hero art. Saturated
pixels (the lime coins and pot) are kept fully opaque so they don't take on the colour behind.
See docs/design/assets.md for what each file is for.
"""

from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DESIGN = ROOT / "docs/design"
OUT = ROOT / "app/public/img"

HERO = DESIGN / "ad464b36.png"  # generation 1
LIFECYCLE = DESIGN / "pixlr-image-6b22ef70e747ffd7495942a5.webp"  # generation 2 (3x2 sheet, 5 tiles)
EMPTY = DESIGN / "pixlr-image-6b22efc824e8fedc522dce78.webp"  # generation 3 (4 in a row)

GROUND = 251.0


def cut_out(img: Image.Image) -> Image.Image:
    rgb = np.asarray(img.convert("RGB")).astype(np.float32)
    # Alpha that explains each pixel as ink over the white ground.
    a_ink = np.max((GROUND - rgb) / GROUND, axis=2).clip(0, 1)
    # Saturated pixels (coins, pot) stay opaque.
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    a_sat = ((sat - 30) / 40).clip(0, 1)
    a = np.maximum(a_ink, a_sat)
    # Paper grain and JPEG noise sit within a few levels of the ground: drop them.
    a = ((a - 0.035) / (1 - 0.035)).clip(0, 1)
    safe = np.where(a > 0, a, 1)[..., None]
    color = ((rgb - GROUND * (1 - a[..., None])) / safe).clip(0, 255)
    out = np.dstack([color, a * 255]).round().astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def trim(img: Image.Image, min_ink: int = 5, pad: int = 6) -> Image.Image:
    """Crop to the drawing. Rows and columns with only a few inked pixels (paper specks, a
    sliver of the neighbouring tile) don't count, and nothing outside the crop is kept."""
    ink = np.asarray(img.getchannel("A")) > 90
    rows = np.nonzero(ink.sum(axis=1) >= min_ink)[0]
    cols = np.nonzero(ink.sum(axis=0) >= min_ink)[0]
    # The drawing is the longest run of inked rows/columns allowing small gaps (open line art).
    def span(idx: np.ndarray, gap: int = 40) -> tuple[int, int]:
        runs, start = [], idx[0]
        for a, b in zip(idx, idx[1:]):
            if b - a > gap:
                runs.append((start, a))
                start = b
        runs.append((start, idx[-1]))
        return max(runs, key=lambda r: r[1] - r[0])
    y0, y1 = span(rows)
    x0, x1 = span(cols)
    return img.crop((max(x0 - pad, 0), max(y0 - pad, 0), min(x1 + 1 + pad, img.width), min(y1 + 1 + pad, img.height)))


def place(img: Image.Image, size: tuple[int, int], fill: tuple[float, float]) -> Image.Image:
    """Centre `img` on a transparent canvas, scaled to at most `fill` of its width and height."""
    w, h = size
    scale = min(w * fill[0] / img.width, h * fill[1] / img.height)
    art = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    canvas.alpha_composite(art, ((w - art.width) // 2, (h - art.height) // 2))
    return canvas


def cell(sheet: Image.Image, cols: int, rows: int, col: int, row: int) -> Image.Image:
    cw, ch = sheet.width / cols, sheet.height / rows
    return sheet.crop((round(col * cw), round(row * ch), round((col + 1) * cw), round((row + 1) * ch)))


def save(img: Image.Image, rel: str) -> None:
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "WEBP", quality=88, method=6, exact=False)
    print(f"{rel:28} {img.width}x{img.height}  {path.stat().st_size // 1024} KB")


def main() -> None:
    # Hero: the whole plate, trimmed, on a 4:3 canvas the arch shows with object-fit: contain.
    hero = trim(cut_out(Image.open(HERO)))
    save(place(hero, (1440, 1080), (0.96, 0.96)), "hero-art.webp")

    # Lifecycle steps. The homepage shows each at 4:3, 16:9 and (on phones) 5:2 with
    # object-fit: cover, so the drawing sits inside the middle band that survives a 5:2 crop.
    sheet = cut_out(Image.open(LIFECYCLE))
    # Tile (2, 0), a camera photographing a scuffed wall, has no slot on the homepage's four steps yet.
    steps = {"fund": (0, 0), "pass-on": (1, 0), "move-out": (0, 1), "dispute": (1, 1)}
    for name, (c, r) in steps.items():
        save(place(trim(cell(sheet, 3, 2, c, r)), (1200, 900), (0.68, 0.52)), f"steps/{name}.webp")

    # Empty states: one 4:3 canvas size for all four, so the app can give fixed dimensions.
    sheet = cut_out(Image.open(EMPTY))
    empties = ["leases", "not-found", "photos", "disputes"]  # window + plant, key on mat, camera + frame, scale
    for i, name in enumerate(empties):
        save(place(trim(cell(sheet, 4, 1, i, 0)), (480, 360), (0.9, 0.9)), f"empty/{name}.webp")


if __name__ == "__main__":
    main()
