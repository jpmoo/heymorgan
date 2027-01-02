#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
"""What screen.py's two curved styles, smooth and nixie, are drawn with: every letter, sky, eye and mouth, drawn here once
and kept in looks.bin, for a small machine that has neither the speed nor the libraries to draw them as it goes. The
shapes are Talaris's (surfaces/ui/appliance-pen.js, `drawn`), at the panel's size.

    python3 pi/looks.py        # writes pi/looks.bin again; needs Pillow, and DejaVu Sans Mono

A tile is how bright each of its pixels is, 0 to 255, and where its corner lies from the place it is put. Nixie's: to GLOW,
the light about the wire; above, the wire itself (screen.py, `ramp`).

looks.bin: zlib over a line of JSON, {style: {name: [dx, dy, w, h, where its pixels start]}}, and then the pixels.
"""

import json
import math
import os
import zlib

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
GLOW = 150
K = 4  # drawn this many times larger, then brought down
W, H, C = 320, 240, 10  # the panel, and the face's blocks


class Pen:
    """Strokes in the face's blocks, or an icon's, `c` pixels each, on a picture of its own."""

    def __init__(self, c: float, line: float, w: int = W, h: int = H, ox: float = 0, oy: float = 0) -> None:
        self.im = Image.new("L", (w * K, h * K))
        self.d = ImageDraw.Draw(self.im)
        self.c, self.line, self.ox, self.oy = c, line, ox, oy

    def at(self, x, y):
        return ((x * self.c + self.ox) * K, (y * self.c + self.oy) * K)

    def path(self, pts, closed=False, by=255, line=None):
        r = (line or self.line) * self.c * K / 2
        at = [self.at(*p) for p in pts]
        if closed:
            at.append(at[0])
        for (x0, y0), (x1, y1) in zip(at, at[1:]):
            n = math.hypot(x1 - x0, y1 - y0) or 1
            nx, ny = (y1 - y0) / n * r, (x0 - x1) / n * r
            self.d.polygon([(x0 + nx, y0 + ny), (x1 + nx, y1 + ny), (x1 - nx, y1 - ny), (x0 - nx, y0 - ny)], fill=by)
        for x, y in at:
            self.d.ellipse([x - r, y - r, x + r, y + r], fill=by)

    def fill(self, pts, by=255):
        self.d.polygon([self.at(*p) for p in pts], fill=by)


def quad(x0, y0, cx, cy, x1, y1, n=40):
    return [((1 - t) ** 2 * x0 + 2 * t * (1 - t) * cx + t * t * x1, (1 - t) ** 2 * y0 + 2 * t * (1 - t) * cy + t * t * y1)
            for t in (i / n for i in range(n + 1))]


def arc(cx, cy, rx, ry, a=0.0, b=2 * math.pi, n=60):
    return [(cx + rx * math.cos(a + (b - a) * i / n), cy + ry * math.sin(a + (b - a) * i / n)) for i in range(n + 1)]


def tile(im, glow, ox=0, oy=0):
    """Brought down to size, its glow about it, and cut to what there is of it."""
    im = im.resize((im.width // K, im.height // K), Image.BOX)
    if glow:
        # A blur as a canvas's shadow is: half its number, as a Gaussian. Twice over, for a wire's thin light.
        halo = im.filter(ImageFilter.GaussianBlur(glow / 2)).point(lambda v: min(255, v * 2))
        im = ImageChops.lighter(halo.point(lambda v: v * GLOW // 255), im.point(lambda v: 0 if v < 24 else GLOW + v * (255 - GLOW) // 255))
    im = im.point(lambda v: 0 if v < 5 else v)
    box = im.getbbox() or (0, 0, 1, 1)
    return (box[0] - ox, box[1] - oy, box[2] - box[0], box[3] - box[1], im.crop(box).tobytes())


def face(thin):
    """Each piece of her face, where it goes on the panel."""
    out, line, glow = {}, .5 if thin else 1.5, 9 if thin else 0

    def draw(name, f, width=line):
        p = Pen(C, width, W + 200, H + 200, 100, 100)
        f(p)
        out[name] = tile(p.im, glow, 100, 100)
    for dx in (-1, 0, 1):
        for name, shut in (("eyes", ()), ("blink", (0, 1)), ("wink", (1,))):
            def eyes(p, dx=dx, shut=shut):
                for k, ex in enumerate((12.4, 19.6)):
                    x = ex + dx * 1.6
                    if k in shut:
                        p.path([(x - 1.8, 7.3), (x + 1.8, 7.3)])
                    elif thin:
                        p.path(arc(x, 7, 1.7, 2.2))
                    else:
                        p.fill(arc(x, 7, 1.7, 2.2))
            draw(f"{name}{dx}", eyes)
    draw("asleep", lambda p: [p.path(quad(ex - 2, 7, ex, 9.2, ex + 2, 7)) for ex in (12.4, 19.6)])
    draw("crossed0", lambda p: [p.path([(ex - 1.6, 5.4 if up else 8.6), (ex + 1.6, 8.6 if up else 5.4)]) for ex in (12.4, 19.6) for up in (0, 1)])
    for name, q in {"smile0": (11.8, 14, 16, 17.6, 20.2, 14), "smile1": (11, 13.5, 16, 20, 21, 13.5), "frown": (11.5, 17, 16, 11.5, 20.5, 17),
                    "hmm": (13.5, 15.2, 16, 15.6, 19, 14)}.items():
        draw(name, lambda p, q=q: p.path(quad(*q)))
    draw("zip", lambda p: (p.path([(13.6, 13.8), (18.4, 18)]), p.path([(18.4, 13.8), (13.6, 18)])))
    for name, r in {"oh": (16, 16, 3, 3.3), "o": (16, 15.2, 2, 1.6), "snore": (16, 15.6, 1.4, 1.5)}.items():
        draw(name, lambda p, r=r: p.path(arc(*r)))
    for k in (0, 1):
        draw(f"wave{k}", lambda p, k=k: [p.path(quad(16 + w * (9.5 + k * 2.6), 5 - k, 16 + w * (11.1 + k * 2.6), 7, 16 + w * (9.5 + k * 2.6), 9 + k)) for w in (-1, 1)])
    for n in range(1, 11):
        draw(f"meter{n}", lambda p, n=n: p.path([(16 - n, 21.5), (16 + n, 21.5)]))
    for k, (x, y, r) in enumerate([(24.5, 9.5, .6), (26.8, 6, 1.1), (29.6, 2.2, 1.8)]):
        draw(f"bubble{k}", lambda p, x=x, y=y, r=r: p.fill(arc(x, y, r, r)))
    for k, s in enumerate((3.2, 2.2)):
        draw(f"z{k}", lambda p, s=s: p.path([(0, 0), (s, 0), (0, s), (s, s)]), .4 if thin else .9)
    for way in (-1, 0, 1):
        for size, c in (("big", 8), ("small", 6)):
            p = Pen(c, line, 200, 200, 100, 60)
            turn = way * .25

            def round_(pts, t=turn):
                return [(x * math.cos(t) - y * math.sin(t), x * math.sin(t) + y * math.cos(t)) for x, y in pts]
            p.fill(round_(quad(-2.4, 4.6, -1.6, 3.8, -1.6, 2) + quad(-1.6, 2, -1.6, 0, 0, 0) + quad(0, 0, 1.6, 0, 1.6, 2) + quad(1.6, 2, 1.6, 3.8, 2.4, 4.6)))
            p.fill(round_(arc(0, 5.9, .7, .7)))
            out[f"bell{way}{size}"] = tile(p.im, glow, 100, 60)
    return out


def sky(thin):
    """The weather's pictures, 12 by 9 of `c`, at the two sizes they are shown in."""
    out = {}
    for c in (4, 8):
        width, glow, pad = .42 if thin else .8, 5 if thin else 0, 20

        def draw(name, f):
            p = Pen(c, width if c > 4 or not thin else .5, 12 * c + 2 * pad, 9 * c + 2 * pad, pad, pad)
            f(p)
            out[f"{name}{c}"] = tile(p.im, glow, pad, pad)

        def body(p, pts, by=255):
            p.path(pts, True, by) if thin else p.fill(pts, by)

        def sun(p, x, y, r, by=255):
            body(p, arc(x, y, r, r), by)
            for k in range(8):
                a = k * math.pi / 4
                p.path([(x + math.cos(a) * (r + 1), y + math.sin(a) * (r + 1)), (x + math.cos(a) * (r + 1.7), y + math.sin(a) * (r + 1.7))], False, by)

        def cloud(p, top):
            # One outline, round its three humps and along its foot.
            pi = math.pi
            body(p, arc(3, top + 3.4, 2, 2, pi / 2, pi * 1.55) + arc(6, top + 2.4, 2.5, 2.5, pi * 1.13, pi * 1.9) + arc(9, top + 3.3, 2.1, 2.1, -pi / 2, pi / 2))

        def rain(p):
            cloud(p, 0)
            for x in (2.5, 5.5, 8.5):
                p.path([(x + .5, 6.6), (x - .3, 8.6)])

        def snow(p):
            cloud(p, 0)
            for k, x in enumerate((2.6, 6, 9.4)):
                p.fill(arc(x, 8.3 if k % 2 else 7.1, .6, .6))
        draw("sun", lambda p: sun(p, 6, 4.5, 2.5))
        draw("partly", lambda p: (sun(p, 4, 3.2, 1.8, 150), cloud(p, 3)))
        draw("cloud", lambda p: cloud(p, 1.8))
        draw("rain", rain)
        draw("snow", snow)
        draw("storm", lambda p: (cloud(p, 0), p.path([(6.6, 5.9), (5.2, 7.4), (6.8, 7.4), (5.6, 9)])))
        draw("fog", lambda p: [p.path([(2 if k % 2 else .6, y), (10 if k % 2 else 11.4, y)]) for k, y in enumerate((1, 3.5, 6, 8.5))])
    return out


def words(thin):
    """The letters, at the two sizes there are: a dot of theirs 2 pixels, and 10 for the time and the temperature."""
    out = {}
    for c, letters in ((2, [chr(n) for n in range(33, 127)] + ["°"]), (10, "0123456789:-°")):
        font = ImageFont.truetype(FONT, round(9.6 * c * K))
        pad = 2 * c + 4
        for ch in letters:
            im = Image.new("L", ((6 * c + 2 * pad) * K, (10 * c + 2 * pad) * K))
            ImageDraw.Draw(im).text(((pad + 2.5 * c) * K, (pad + 7 * c) * K), ch, 255, font, anchor="ms",
                                    stroke_width=0 if thin else max(1, round(.06 * c * K)), stroke_fill=255)
            out[f"{c}{ch}"] = tile(im, (3 if c == 2 else 9) if thin else 0, pad, pad)
    return out


def main() -> None:
    index, pixels = {}, b""
    for style, thin in (("smooth", False), ("nixie", True)):
        index[style] = {}
        for name, (x, y, w, h, bits) in {**face(thin), **sky(thin), **words(thin)}.items():
            index[style][name] = [x, y, w, h, len(pixels)]
            pixels += bits
    with open(os.path.join(HERE, "looks.bin"), "wb") as f:
        f.write(zlib.compress(json.dumps(index, separators=(",", ":"), ensure_ascii=True).encode() + b"\n" + pixels, 9))
    print(f"looks.bin: {os.path.getsize(os.path.join(HERE, 'looks.bin')) // 1024} KB, {len(pixels) // 1024} KB of pixels")


if __name__ == "__main__":
    main()
