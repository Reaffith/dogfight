"""
Generates the game's assets into public/assets/: sprite sheets with JSON atlases, sound effects,
arena definitions and the manifest. The output is committed; run this only to change the art.

    python3 tools/make_assets.py        # needs Pillow and NumPy

Sprites are drawn at 4x and downsampled for anti-aliasing. Atlas frames are anchored at their centre;
`scale` is pixels per world unit (sprites are drawn at 2x so they stay sharp on retina screens).
"""
import json
import math
import random
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent / "public" / "assets"
SCALE = 2  # px per world unit in the final sheets
SS = 4  # supersampling factor while drawing
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def hex_rgba(h, a=255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


class Cell:
    """A drawing surface of `size` world units, origin at the centre, drawn at SCALE*SS px per unit."""

    def __init__(self, size):
        self.size = size
        self.k = SCALE * SS
        self.img = Image.new("RGBA", (size * self.k, size * self.k), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.img)

    def p(self, x, y):
        return ((x + self.size / 2) * self.k, (y + self.size / 2) * self.k)

    def poly(self, pts, fill=None, outline=None, width=0):
        self.d.polygon([self.p(x, y) for x, y in pts], fill=fill)
        if outline:
            q = [self.p(x, y) for x, y in pts]
            self.d.line(q + [q[0]], fill=outline, width=int(width * self.k), joint="curve")

    def ellipse(self, cx, cy, rx, ry, fill=None, outline=None, width=0):
        x0, y0 = self.p(cx - rx, cy - ry)
        x1, y1 = self.p(cx + rx, cy + ry)
        self.d.ellipse([x0, y0, x1, y1], fill=fill, outline=outline, width=int(width * self.k))

    def line(self, pts, fill, width):
        self.d.line([self.p(x, y) for x, y in pts], fill=fill, width=int(width * self.k))

    def final(self):
        px = self.size * SCALE
        return self.img.resize((px, px), Image.LANCZOS)


def glow(cell, radius_px):
    """Adds a soft glow under the existing drawing."""
    blur = cell.img.filter(ImageFilter.GaussianBlur(radius_px * SS))
    out = Image.alpha_composite(blur, cell.img)
    cell.img = out
    cell.d = ImageDraw.Draw(cell.img)


# ---------------------------------------------------------------- ships, bullets, pickups
PLAYER = {
    "p1": ("#d8e6ff", "#7fb3ff", "#2d6cdf"),
    "bot": ("#ffd9c2", "#eb6834", "#9c3a12"),
}
EFFECT = {"shield": ("#5ce1e6", "S"), "rapid": ("#ffd166", "R"), "homing": ("#e36ad6", "H")}


def ship(colors, thrust):
    c = Cell(64)
    fill, stroke, cockpit = colors
    if thrust:
        c.poly([(-9, -5), (-29, 0), (-9, 5)], fill=hex_rgba("#ffb347"))
        c.poly([(-9, -2.5), (-19, 0), (-9, 2.5)], fill=hex_rgba("#fff1b8"))
    hull = [(20, 0), (-12, -12), (-6, 0), (-12, 12)]
    c.poly(hull, fill=hex_rgba(fill), outline=hex_rgba(stroke), width=2)
    c.ellipse(4, 0, 5, 3, fill=hex_rgba(cockpit))
    return c.final()


def bullet(color):
    c = Cell(64)
    c.line([(-7, 0), (3, 0)], fill=hex_rgba(color), width=3)
    c.ellipse(3, 0, 1.5, 1.5, fill=hex_rgba(color))
    c.ellipse(-7, 0, 1.5, 1.5, fill=hex_rgba(color))
    glow(c, 4)
    return c.final()


def pickup(effect):
    color, letter = EFFECT[effect]
    c = Cell(64)
    c.ellipse(0, 0, 14, 14, fill=(11, 16, 32, 220), outline=hex_rgba(color), width=2.5)
    font = ImageFont.truetype(FONT, int(15 * c.k))
    x, y = c.p(0, 1)
    c.d.text((x, y), letter, font=font, fill=hex_rgba(color), anchor="mm")
    glow(c, 3)
    return c.final()


# ---------------------------------------------------------------- asteroids
ROCK_RADIUS = {"large": 42, "medium": 26, "small": 15}
ROCK_CELL = {"large": 96, "medium": 64, "small": 40}


def rock(size, variant, hunter):
    rnd = random.Random(1000 * variant + ROCK_RADIUS[size])
    r = ROCK_RADIUS[size]
    c = Cell(ROCK_CELL[size])
    n = rnd.randint(9, 12)
    pts = []
    for i in range(n):
        a = i / n * 2 * math.pi
        rr = r * (0.8 + rnd.random() * 0.26)
        pts.append((math.cos(a) * rr, math.sin(a) * rr))
    c.poly(pts, fill=hex_rgba("#2a2f3d"), outline=hex_rgba("#ff6b6b" if hunter else "#9aa3b5"), width=2)
    for _ in range(2 + (size == "large") * 2):
        cr = r * rnd.uniform(0.1, 0.2)
        ang = rnd.uniform(0, 2 * math.pi)
        dist = rnd.uniform(0, r * 0.5)
        c.ellipse(math.cos(ang) * dist, math.sin(ang) * dist, cr, cr, fill=hex_rgba("#20242f"),
                  outline=hex_rgba("#3a4152"), width=1)
    return c.final()


# ---------------------------------------------------------------- fx
def spark():
    c = Cell(16)
    for i, (rad, col) in enumerate([(8, (255, 170, 60, 40)), (5, (255, 210, 90, 120)), (2.5, (255, 250, 220, 255))]):
        c.ellipse(0, 0, rad, rad, fill=col)
    glow(c, 2)
    return c.final()


def dust():
    c = Cell(16)
    c.ellipse(0, 0, 4, 4, fill=(185, 192, 210, 230))
    glow(c, 2)
    return c.final()


# ---------------------------------------------------------------- sheet packing
def pack(name, frames, cols):
    """Packs equal-height rows of (frame name, image) into a sheet + atlas JSON."""
    rows, x, y, row_h, sheet_w = [], 0, 0, 0, 0
    placed = {}
    for i, (fname, img) in enumerate(frames):
        if i and i % cols == 0:
            y += row_h
            x, row_h = 0, 0
        placed[fname] = (x, y, img)
        x += img.width
        row_h = max(row_h, img.height)
        sheet_w = max(sheet_w, x)
    sheet = Image.new("RGBA", (sheet_w, y + row_h), (0, 0, 0, 0))
    atlas = {"image": f"{name}.png", "scale": SCALE, "frames": {}}
    for fname, (fx, fy, img) in placed.items():
        sheet.paste(img, (fx, fy))
        atlas["frames"][fname] = {"x": fx, "y": fy, "w": img.width, "h": img.height}
    (ROOT / "sprites").mkdir(parents=True, exist_ok=True)
    sheet.save(ROOT / "sprites" / f"{name}.png", optimize=True)
    (ROOT / "sprites" / f"{name}.json").write_text(json.dumps(atlas, indent=1) + "\n")
    return sheet.size


# ---------------------------------------------------------------- sounds
RATE = 22050


def save_wav(name, samples):
    samples = np.clip(samples, -1, 1)
    data = (samples * 32767).astype("<i2").tobytes()
    (ROOT / "sounds").mkdir(parents=True, exist_ok=True)
    with wave.open(str(ROOT / "sounds" / f"{name}.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(data)


def lowpass(x, alpha):
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc += alpha * (v - acc)
        y[i] = acc
    return y


def sounds():
    rng = np.random.default_rng(7)
    t = lambda dur: np.arange(int(RATE * dur)) / RATE  # noqa: E731
    # fire: a falling "pew"
    tt = t(0.14)
    freq = 1400 * (350 / 1400) ** (tt / 0.14)
    phase = 2 * np.pi * np.cumsum(freq) / RATE
    tone = np.sin(phase) + 0.3 * np.sin(2 * phase)
    save_wav("fire", 0.32 * tone * np.exp(-tt * 18) * np.minimum(1, tt * 400))
    # hit: short noisy click with a thump
    tt = t(0.10)
    hit = 0.6 * lowpass(rng.uniform(-1, 1, tt.size), 0.35) + 0.5 * np.sin(2 * np.pi * 180 * tt)
    save_wav("hit", 0.45 * hit * np.exp(-tt * 40))
    # explosion: low-passed noise with a rumble
    tt = t(0.9)
    boom = lowpass(rng.uniform(-1, 1, tt.size), 0.08) * 3 + 0.4 * np.sin(2 * np.pi * 55 * tt)
    save_wav("explosion", 0.55 * boom * np.exp(-tt * 4.5) * np.minimum(1, tt * 200))
    # pickup: two rising notes
    tt = t(0.3)
    f = np.where(tt < 0.12, 880, 1320)
    chime = np.sin(2 * np.pi * np.cumsum(f) / RATE)
    env = np.where(tt < 0.12, np.exp(-(tt) * 10), np.exp(-(tt - 0.12) * 12))
    save_wav("pickup", 0.35 * chime * env)


# ---------------------------------------------------------------- arenas + manifest
ARENAS = {
    "classic": {"name": "Classic", "width": 1600, "height": 900, "asteroids": 5, "hunters": 1, "rockBudget": 20,
                "pickupEvery": 9, "maxPickups": 2},
    "belt": {"name": "Asteroid Belt", "width": 1600, "height": 900, "asteroids": 9, "hunters": 2, "rockBudget": 36,
             "pickupEvery": 7, "maxPickups": 3},
    "open": {"name": "Open Space", "width": 2000, "height": 1125, "asteroids": 3, "hunters": 0, "rockBudget": 12,
             "pickupEvery": 12, "maxPickups": 2},
}


def main():
    frames = []
    for pid, colors in PLAYER.items():
        frames += [(f"ship-{pid}", ship(colors, False)), (f"ship-{pid}-thrust", ship(colors, True))]
    frames += [("bullet-p1", bullet("#fff3b0")), ("bullet-bot", bullet("#ff9b6a")), ("bullet-homing", bullet("#e36ad6"))]
    frames += [(f"pickup-{e}", pickup(e)) for e in EFFECT]
    ships = pack("ships", frames, 5)

    frames = []
    for size in ("large", "medium", "small"):
        frames += [(f"rock-{size}-{v}", rock(size, v, False)) for v in range(4)]
        frames += [(f"rock-{size}-{v}-hunter", rock(size, v, True)) for v in range(4)]
    rocks = pack("rocks", frames, 8)
    fx = pack("fx", [("spark", spark()), ("dust", dust())], 2)

    sounds()
    (ROOT / "arenas").mkdir(parents=True, exist_ok=True)
    for aid, arena in ARENAS.items():
        (ROOT / "arenas" / f"{aid}.json").write_text(json.dumps({"id": aid, **arena}, indent=1) + "\n")

    def item(id_, type_, url, required, group):
        return {"id": id_, "type": type_, "url": url, "required": required, "group": group}

    assets = [
        item("ships.img", "image", "sprites/ships.png", True, "sprites"),
        item("ships.atlas", "json", "sprites/ships.json", True, "sprites"),
        item("rocks.img", "image", "sprites/rocks.png", False, "sprites"),
        item("rocks.atlas", "json", "sprites/rocks.json", False, "sprites"),
        item("fx.img", "image", "sprites/fx.png", False, "sprites"),
        item("fx.atlas", "json", "sprites/fx.json", False, "sprites"),
    ]
    assets += [item(f"sfx.{s}", "audio", f"sounds/{s}.wav", False, "sounds") for s in ("fire", "hit", "explosion", "pickup")]
    assets += [item(f"arena.{a}", "json", f"arenas/{a}.json", True, "arenas") for a in ARENAS]
    (ROOT / "manifest.json").write_text(json.dumps({"version": 1, "assets": assets}, indent=1) + "\n")
    print("ships", ships, "rocks", rocks, "fx", fx)


if __name__ == "__main__":
    main()
