#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
"""Morgan on a small screen with four buttons beside it (Argon's POD: 320x240), in the style and color chosen on it.

A `lights` helper (daemon.mjs, startLights), as lights.py is: Morgan starts it, keeps it running, and tells it its
state, one word a line on stdin (idle, listening, transcribing, thinking, consulting, speaking, muted, asleep,
offline). It answers "sleep" and "wake" on stdout (protocol 1.22): asleep, she still listens for her wake word, but
answers only "wake up", by waking. It watches Morgan's socket too, for how loud Morgan
is speaking (`level`, protocol §3), so the mouth moves with the voice.

The buttons choose the screen:

    1  Morgan   her face, listening. Idle, a smile that blinks and glances; listening, eyes wide and your loudness
                beneath; thinking, eyes looking about and an antenna sending (quicker when she asks Claude);
                speaking, happy eyes and a mouth as open as her voice is loud.
    2  Asleep   her eyes closed, dozing: she listens only for "Hey Morgan, wake up", and wakes to 1 when she hears it.
    3  Weather  where this device stays, as Morgan has it (`heymorgan device place`), from Open-Meteo, every quarter
                hour.
    4  Status   her link to the server, her models, the Claude account she asks with, and the Dot itself. Again, or a
                touch, its second page: the style (blocks, round lamps, a CRT, a Nixie's glowing wire, or smooth) and
                the color, each chosen with a touch. The first time there it asks for two marks to be touched, to learn
                where the panel feels what it shows. And once more, its third: how long it is left before the clock
                comes, and before it goes dim on black, whatever its color.

A bell in the top right corner of her face and the clock while any timer or reminder is set; ringing as one goes off.

On 3 or 4 she still listens; "Hey Morgan" brings her face back. Away from the server, her face shows it with
crossed-out eyes, and the status says so.

A picture is how bright each pixel is, put in the chosen color as it goes to the panel; the curved styles are laid down
from pieces drawn beforehand (looks.py, looks.bin).

It draws straight on the framebuffer (fbtft, RGB565) and writes only the rows that changed: the panel's SPI link manages
about 13 whole frames a second. Needs nothing beyond Python and python3-libgpiod. The text console must be kept off the
panel (`fbcon=map:9` in cmdline.txt), or its cursor draws over the screen.

    heymorgan device lights "python3 /home/jpmoo/heymorgan/pi/screen.py"
    python3 pi/screen.py --demo            # every face in turn, without Morgan
    python3 pi/screen.py --show weather    # one screen, without Morgan; --style nixie, --color paper: so
    python3 pi/screen.py --buttons         # say which pin each press is on
"""

import argparse
import json
import math
import os
import random
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import zlib

W, H = 320, 240


def rgb565(r: int, g: int, b: int) -> bytes:
    return struct.pack("<H", ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3))


BLACK = rgb565(0, 0, 0)

# What she can be drawn in (Talaris's Morgan Appliance Mode has the same): a light on black, or ink on paper.
COLORS = {"green": (0x33, 0xFF, 0x33), "amber": (0xFF, 0xB0, 0x00), "orange": (0xFF, 0x7A, 0x1A), "red": (0xFF, 0x4B, 0x3E),
          "pink": (0xFF, 0x6E, 0xC7), "purple": (0xB9, 0x8C, 0xFF), "blue": (0x40, 0xA0, 0xFF), "cyan": (0x4D, 0xF0, 0xE0),
          "white": (0xF0, 0xF0, 0xF0), "paper": (0x2B, 0x26, 0x20)}
GROUNDS = {"paper": (0xEC, 0xE5, 0xD6)}
# And how: blocks with a terminal's scanlines; round lamps; a CRT; a Nixie's wire; drawn smoothly.
STYLES = {"pixels": "Pixels", "dots": "Dots", "crt": "CRT", "nixie": "Nixie", "smooth": "Smooth"}
CURVED = ("nixie", "smooth")
NIGHT = 0.36  # how much of its light is left, dimmed for the night
GLOW = 150  # in a Nixie's pieces, as bright as the light about the wire gets (looks.py)


def mixed(a: tuple, b: tuple, by: float) -> tuple:
    return tuple(x + (y - x) * by for x, y in zip(a, b))


_ramps: dict[tuple, tuple[bytes, bytes]] = {}


def ramp(style: str, color: str, dim: bool, night: bool = False) -> tuple[bytes, bytes]:
    """How bright (0 to 255) to the panel's color, as two tables: its low byte and its high. Dimmed, all of it less; at
    night (left alone a good while) dimmer yet, and on black: paper's words in the paper's own color."""
    key = (style, color, dim, night)
    if key not in _ramps:
        ink, ground, k = COLORS[color], GROUNDS.get(color, (0, 0, 0)), (0.42 if dim else 1.0) * (NIGHT if night else 1.0)
        light = night or color not in GROUNDS
        if night:
            ink, ground = GROUNDS.get(color, ink), (0, 0, 0)
        wire = mixed(ink, (255, 255, 255), 0.5) if style == "nixie" and light else ink
        out = []
        for v in range(256):
            if style != "nixie":
                c = mixed(ground, ink, v / 255 * k)
            else:
                # The glow fainter on paper: dark on light shows more of it.
                about = mixed(ground, ink, min(v, GLOW) / GLOW * (0.8 if light else 0.45) * k)
                c = mixed(about, mixed(ground, wire, k), max(0, v - GLOW) / (255 - GLOW))
            out.append(rgb565(*(int(x) for x in c)))
        _ramps[key] = (bytes(x[0] for x in out), bytes(x[1] for x in out))
    return _ramps[key]


STATE = os.path.join(os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"), "heymorgan")


def kept(what: str) -> str:
    """What was last chosen here ("color", "style"), or learned ("touch"); "" for nothing yet."""
    try:
        return open(os.path.join(STATE, f"screen-{what}"), encoding="utf-8").read().strip()
    except OSError:
        return ""


def keep(what: str, value: str) -> None:
    try:
        os.makedirs(STATE, exist_ok=True)
        with open(os.path.join(STATE, f"screen-{what}"), "w", encoding="utf-8") as f:
            f.write(value + "\n")
    except OSError:
        pass


def chosen(what: str, among, first: str) -> str:
    """The color or style chosen on the status's second page; else screen.env's COLOR or STYLE; else `first`."""
    return next((c for c in (kept(what), settings().get(what.upper(), "").lower()) if c in among), first)


# ---------------------------------------------------------------- a picture, in blocks


class Picture:
    """Lit blocks on a grid, `cell` pixels each (10 for the face, 2 for text); and, in a curved style, pieces of looks.bin
    in place of what there is a piece for (`marks`: its name, where, and whether it is cut out of what is under it)."""
    style = "pixels"  # all of them, as chosen (Screens.wear)

    def __init__(self, cell: int, gap: int, dim: bool = False) -> None:
        self.cell, self.gap, self.dim = cell, gap, dim
        self.color, self.night = "green", False
        self.marks: list[tuple[str, int, int, bool]] = []
        self.plates: list[tuple[int, int, int, int, str]] = []  # patches of other colors: x, y, w, h in pixels, and which
        self.style = Picture.style  # as it was when begun, though a touch change it meanwhile
        self.curved = self.style in CURVED
        # Her face lowered by what a curved style leaves empty beneath her smile, so that it is in the middle.
        self.low = {"nixie": 15, "smooth": 11}.get(self.style, 0)
        self.cols, self.rows = W // cell, H // cell
        self.on: set[tuple[int, int]] = set()

    def dot(self, x: int, y: int) -> None:
        if 0 <= x < self.cols and 0 <= y < self.rows:
            self.on.add((x, y))

    def box(self, x: int, y: int, w: int, h: int) -> None:
        for i in range(w):
            for j in range(h):
                self.dot(x + i, y + j)

    def row(self, x0: int, x1: int, y: int) -> None:
        for x in range(x0, x1 + 1):
            self.dot(x, y)

    def key(self) -> tuple:
        """What it is a picture of: the same, and there is nothing to draw."""
        return (self.style, self.color, self.dim, self.night, self.cell, self.on, self.marks, self.plates)

    def mark(self, name: str, x: int, y: int, cut: bool = False) -> bool:
        """A piece at (x, y), in pixels. False where there is none, or the style has no need of it: blocks, then."""
        if not self.curved or name not in pieces(self.style):
            return False
        self.marks.append((name, x, y, cut))
        return True

    def text(self, x: int, y: int, s: str, scale: int = 1, cut: bool = False) -> int:
        """Words in the 5x7 font at (x, y), each dot `scale` blocks; answers where they end. `cut`: out of a lit box."""
        for ch in s:
            if ch == " " or self.mark(f"{self.cell * scale}{ch}", x * self.cell, y * self.cell, cut):
                x += 6 * scale
                continue
            if cut:
                self.on -= {(x + i, y + j) for i, bits in enumerate(FONT.get(ch, FONT["?"])) for j in range(7) if bits >> j & 1}
                x += 6 * scale
                continue
            cols = FONT.get(ch, FONT["?"])
            for i, bits in enumerate(cols):
                for j in range(7):
                    if bits >> j & 1:
                        self.box(x + i * scale, y + j * scale, scale, scale)
            x += 6 * scale
        return x

    def centered(self, y: int, s: str, scale: int = 1) -> None:
        self.text((self.cols - (6 * len(s) - 1) * scale) // 2, y, s, scale)

    def icon(self, x: int, y: int, name: str, scale: int) -> None:
        """The sky, 12 by 9."""
        self.sprite(x, y, ICONS[name], scale, f"{name}{self.cell * scale}")

    def sprite(self, x: int, y: int, art: list[str], scale: int = 1, name: str = "") -> None:
        if name and self.mark(name, x * self.cell, y * self.cell):
            return
        for j, line in enumerate(art):
            for i, c in enumerate(line):
                if c != " ":
                    self.box(x + i * scale, y + j * scale, scale, scale)


# The classic 5x7 dot-matrix font, a column a byte, its low bit at the top.
_FONT = """\
 0000000000 !00005F0000 "0007000700 #147F147F14 $242A7F2A12 %2313086462 &3649552250 '0005030000 (001C224100
 )0041221C00 *082A1C2A08 +08083E0808 ,0050300000 -0808080808 .0060600000 /2010080402 03E5149453E 100427F4000
 24261514946 32141454B31 41814127F10 52745454539 63C4A494930 70171090503 83649494936 90649492916 :0036360000
 ;0056360000 <0008142241 =1414141414 >4122140800 ?0201510906 @3249794132 A7E1111117E B7F49494936 C3E41414122
 D7F4141221C E7F49494941 F7F09090101 G3E41415132 H7F0808087F I00417F4100 J2040413F01 K7F08142241 L7F40404040
 M7F0204027F N7F0408107F O3E4141413E P7F09090906 Q3E4151215E R7F09192946 S4649494931 T01017F0101 U3F4040403F
 V1F2040201F W7F2018207F X6314081463 Y0304780403 Z6151494543 [00007F4141 \\0204081020 ]41417F0000 ^0402010204
 _4040404040 `0001020400 a2054545478 b7F48444438 c3844444420 d384444487F e3854545418 f087E090102 g081454543C
 h7F08040478 i00447D4000 j2040443D00 k007F102844 l00417F4000 m7C04180478 n7C08040478 o3844444438 p7C14141408
 q081414187C r7C08040408 s4854545420 t043F444020 u3C4040207C v1C2040201C w3C4030403C x4428102844 y0C5050503C
 z4464544C44 {0008364100 |00007F0000 }0041360800 ~1008081008 °0609090600"""
FONT = {tok[0]: [int(tok[1 + 2 * i:3 + 2 * i], 16) for i in range(5)] for tok in _FONT.replace("\\\\", "\\").split()}
FONT[" "] = [0, 0, 0, 0, 0]

# ---------------------------------------------------------------- the styles

_pieces: dict[str, dict[str, tuple[int, int, int, list[bytes]]]] = {}


def pieces(style: str) -> dict[str, tuple[int, int, int, list[bytes]]]:
    """A curved style's pieces (looks.py): each where its corner lies from the place it is put, how wide, and its rows."""
    if not _pieces:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "looks.bin"), "rb") as f:
            index, _, pixels = zlib.decompress(f.read()).partition(b"\n")
        for name, every in json.loads(index).items():
            _pieces[name] = {k: (x, y, w, [pixels[at + j * w:at + (j + 1) * w] for j in range(h)]) for k, (x, y, w, h, at) in every.items()}
    return _pieces[style]


_stamps: dict[tuple[str, int], list[bytes]] = {}


def stamp(style: str, c: int) -> list[bytes]:
    """One block of `c` pixels, in a style: its rows."""
    key = (style, c)
    if key not in _stamps:
        def lit(x: int, y: int) -> int:
            if style == "dots":
                # Round, its edge softened; too small to be, a bright corner and the rest of it dimmer.
                return [[255, 200], [200, 110]][y][x] if c < 4 else round(255 * max(0.0, min(1.0, c * 0.46 + 0.5 - math.hypot(x + 0.5 - c / 2, y + 0.5 - c / 2))))
            if style == "crt":
                return 255 if (y < c - 1 if c < 4 else y % 4 < 3) else 100 if c < 4 else 0
            if style in CURVED:
                return 255
            # A terminal's: a dark gap right and below, where there is room for one, and every other line a little dimmer.
            return 0 if c >= 8 and (x == c - 1 or y == c - 1) else 184 if y % 2 else 255
        _stamps[key] = [bytes(lit(x, y) for x in range(c)) for y in range(c)]
    return _stamps[key]


_CUT = bytes(255 - v for v in range(256))


def drawn(p: Picture) -> bytearray:
    """A picture as how bright each pixel is, a byte each, row by row."""
    f, c = bytearray(W * H), p.cell
    if p.style == "crt":
        # A CRT's light spills over about each block, more of it nearer.
        for by, v in ((0.45, 26), (0.2, 41)) if c >= 4 else ((0.5, 30),):
            r = max(1, round(c * by))
            row = bytes([v]) * (c + 2 * r)
            for x, y in p.on:
                left, right = max(0, x * c - r), min(W, x * c + c + r)
                for j in range(max(0, y * c - r), min(H, y * c + c + r)):
                    f[j * W + left:j * W + right] = row[:right - left]
    rows = stamp(p.style, c)
    for x, y in p.on:
        at = y * c * W + x * c
        for row in rows:
            f[at:at + c] = row
            at += W
    for name, x, y, cut in p.marks:
        dx, dy, w, rows = pieces(p.style)[name]
        x, y = x + dx, y + dy
        left, right = max(0, x), min(W, x + w)
        if left >= right:
            continue
        none = bytes(right - left)
        for j, row in enumerate(rows, y):
            if not 0 <= j < H:
                continue
            row, at = row[left - x:right - x], j * W
            under = f[at + left:at + right]
            # What two pieces share (one's glow over the other) is the brighter of them.
            f[at + left:at + right] = bytes(map(min, under, row.translate(_CUT))) if cut else row if under == none else bytes(map(max, under, row))
    return f


# ---------------------------------------------------------------- her face (10-pixel blocks: 32 by 24)

EYES = (10, 21)  # the centers of the eyes, by column


def eyes_open(p: Picture, dx: int = 0, dy: int = 0, tall: int = 4) -> None:
    for e in EYES:
        p.box(e - 1 + dx, 6 - (tall - 4) + dy, 3, tall)


def eyes_shut(p: Picture) -> None:
    for e in EYES:
        p.row(e - 1, e + 1, 9)


def eyes_asleep(p: Picture) -> None:
    for e in EYES:
        p.dot(e - 2, 8)
        p.row(e - 1, e + 1, 9)
        p.dot(e + 2, 8)


def eyes_happy(p: Picture) -> None:
    for e in EYES:
        p.dot(e, 6)
        p.dot(e - 1, 7)
        p.dot(e + 1, 7)
        p.dot(e - 2, 8)
        p.dot(e + 2, 8)


def eyes_crossed(p: Picture) -> None:
    for e in EYES:
        for i in range(-1, 2):
            p.dot(e + i, 7 + i)
            p.dot(e + i, 7 - i)


def smile(p: Picture, depth: int = 1) -> None:
    """0, a shallow smile; 1, a smile; 2, a broad grin, open."""
    if depth <= 0:
        p.dot(9, 15)
        p.dot(22, 15)
        p.row(10, 21, 16)
        return
    p.dot(7, 14)
    p.dot(24, 14)
    p.dot(8, 15)
    p.dot(23, 15)
    p.row(9, 10, 16)
    p.row(21, 22, 16)
    p.row(11, 20, 17)
    if depth >= 2:
        p.dot(6, 13)
        p.dot(25, 13)
        p.row(8, 23, 14)


def mouth_open(p: Picture, h: int) -> None:
    """Speaking: a smile's top edge, and below it a mouth as open as `h` (0 to 4)."""
    p.dot(8, 14)
    p.dot(23, 14)
    p.row(9, 22, 15)
    if h == 0:
        p.row(11, 20, 16)
        return
    for y in range(16, 16 + h):
        p.dot(9 + (y - 15) // 2, y)
        p.dot(22 - (y - 15) // 2, y)
    p.row(10 + h // 2, 21 - h // 2, 16 + h)


def mouth_small(p: Picture) -> None:
    p.row(14, 17, 15)
    p.dot(13, 16)
    p.dot(18, 16)
    p.row(14, 17, 17)


def eyes_wide(p: Picture) -> None:
    for e in EYES:
        p.box(e - 2, 4, 5, 6)


def mouth_oh(p: Picture) -> None:
    p.row(14, 17, 14)
    p.box(13, 15, 1, 3)
    p.box(18, 15, 1, 3)
    p.row(14, 17, 18)


def mouth_flat(p: Picture, dx: int = 0) -> None:
    p.row(12 + dx, 19 + dx, 16)


def antenna(p: Picture, wave: int) -> None:
    """On her head, sending: rings going out from its tip, `wave` 0 to 3."""
    p.row(15, 16, 1)
    p.row(15, 16, 2)
    p.row(15, 16, 3)
    for r in range(1, wave + 1):
        for y, lean in ((0, 0), (1, 1), (2, 0)):
            p.dot(14 - 2 * r - lean, y)
            p.dot(17 + 2 * r + lean, y)


def meter(p: Picture, level: float) -> None:
    n = round(max(0.0, min(1.0, level)) * 10)
    if n and not p.mark(f"meter{n}", 0, 0):
        p.row(16 - n, 15 + n, 21)


# ---------------------------------------------------------------- her face as an old emoticon, sideways

# Eyes and mouths in the 5x7 font's own terms (a column a byte, low bit at the top), drawn two blocks a dot.
EMO = {
    "eyes": FONT[":"], "blink": [0x00, 0x00, 0x36, 0x00, 0x00], "wink": FONT[";"], "shut": [0x00, 0x00, 0x7F, 0x00, 0x00],
    "crossed": FONT["X"],
    "smile0": [0x00, 0x22, 0x1C, 0x00, 0x00], "frown0": [0x00, 0x1C, 0x22, 0x00, 0x00], "smile1": FONT[")"], "grin": FONT["D"], "oh": FONT["O"], "o": FONT["o"],
    "flat": [0x1C, 0x00, 0x00, 0x00, 0x00], "hmm": [0x30, 0x0E, 0x00, 0x00, 0x00], "hmm2": FONT["\\"], "frown": FONT["("], "zip": FONT["X"],
}
SMILES = ("smile0", "smile1", "grin")


# Where her face's top is: a usual face (eyes and a smile) in the middle of the screen, eyes not moving whatever the mouth.
FACE_TOP = 3


def emoticon(p: Picture, eyes: str | None, mouth: str | None, x: int = 9, y: int = FACE_TOP, dx: int = 0) -> None:
    """Eyes and a mouth as typed, ":)", then turned a quarter clockwise to stand upright: the eyes on top, the mouth
    beneath. Each dot is two blocks. The eyes keep their place whatever they are; the mouth's first dot comes two dots
    below where open eyes end, whatever its shape. `eyes` None: drawn by whoever called. `dx`: the eyes looking aside."""
    def put(cols: list[int], down: int, aside: int = 0) -> None:
        for c, bits in enumerate(cols):
            for r in range(7):
                if bits >> r & 1:
                    # Typed (column c, row r) turned clockwise: across 6 - r, down c.
                    p.box(x + (6 - r + aside) * 2, y + (down + c) * 2, 2, 2)
    if eyes and not p.mark(f"{eyes}{dx}", 0, p.low):
        put(EMO[eyes], 0, dx)
    if not mouth or p.mark(mouth, 0, p.low):
        return
    cols = EMO[mouth]
    first = next((c for c, bits in enumerate(cols) if bits), 0)
    # Under the middle of the eyes (rows 1 to 5, as typed), whichever rows of its cell the glyph is drawn in.
    rows = [r for bits in cols for r in range(7) if bits >> r & 1] or [3]
    put(cols, 5 - first, round(3 - (min(rows) + max(rows)) / 2) * -1)


def sleeping_eyes(p: Picture, x: int = 9, y: int = FACE_TOP) -> None:
    """Shut, peacefully: each eye a little arc, its ends up, where open eyes stand (blocks, not dots: finer)."""
    if p.mark("asleep", 0, p.low):
        return
    for left in (x + 1, x + 7):
        p.sprite(left, y + 3, ["#   #", "## ##", " ### "])


def cross_eyes(p: Picture, x: int = 9, y: int = FACE_TOP) -> None:
    """Narrowed: each eye a flat bar, as wide as an open eye and half as tall."""
    p.box(x + 2, y + 3, 4, 2)
    p.box(x + 8, y + 3, 4, 2)


WAVE_SMALL = [" #", "# ", "# ", " #"]
WAVE_BIG = [" #", "# ", "# ", "# ", "# ", " #"]


def waves(p: Picture, n: int, y: int = FACE_TOP) -> None:
    """Sound coming in, at both sides of her eyes: `n` arcs a side, 1 or 2."""
    if p.mark("wave0", 0, p.low):
        if n >= 2:
            p.mark("wave1", 0, p.low)
        return
    # Clear of her eyes even as they glance aside or wink.
    p.sprite(5, y + 3, WAVE_SMALL)
    p.sprite(25, y + 3, [r[::-1] for r in WAVE_SMALL])
    if n >= 2:
        p.sprite(2, y + 2, WAVE_BIG)
        p.sprite(28, y + 2, [r[::-1] for r in WAVE_BIG])


BELL = ["  #  ", " ### ", " ### ", " ### ", "#####", "     ", "  #  "]


def bell(p: Picture, rock: int = 0, low: bool = False) -> None:
    """A little bell in the top right corner (`low`: the bottom right, clear of the clock's time); `rock`, -1 or 1,
    swung to a side as it rings."""
    art = BELL if not rock else [(" " + r)[:5] if rock > 0 else (r + " ")[1:] for r in BELL[:5]] + BELL[5:]
    if p.cell >= 10:
        if not p.mark(f"bell{rock}big", 290, 3):
            p.sprite(p.cols - 6, 0, art)
    elif not p.mark(f"bell{rock}small", W - 21, 2 * (p.rows - 23) if low else 4):
        p.sprite(p.cols - 18, p.rows - 23 if low else 2, art, 3)


def snoring(p: Picture, x: int = 9, y: int = FACE_TOP) -> None:
    """A small round mouth, asleep."""
    if not p.mark("snore", 0, p.low):
        p.sprite(x + 5, y + 11, [" ## ", "#  #", "#  #", " ## "])


def bubbles(p: Picture, n: int) -> None:
    """Thought bubbles rising to the upper right: the first `n` (0 to 3) of small, middling, large."""
    if p.curved:
        for k in range(n):
            p.mark(f"bubble{k}", 0, 0)
        return
    if n >= 1:
        p.box(24, 9, 1, 1)
    if n >= 2:
        p.box(26, 5, 2, 2)
    if n >= 3:
        p.row(29, 30, 0)
        p.box(28, 1, 1, 2)
        p.box(31, 1, 1, 2)
        p.row(29, 30, 3)


Z_BIG = ["####", "  # ", " #  ", "####"]
Z_SMALL = ["###", " # ", "###"]

# ---------------------------------------------------------------- what is known


class Morgan:
    """What Morgan has said: her state, how loud, whether muted, and her status for screen 4."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.state = "idle"
        self.since = time.monotonic()
        self.muted = False
        self.asleep = False
        self.level = {"morgan": (0.0, 0.0), "user": (0.0, 0.0)}
        self.status: dict = {}
        self.account = ""
        self.config: dict = {}
        self.status_at = 0.0
        self.woke = 0.0  # when the wake word was last heard
        self.ask_now = threading.Event()
        self.stirred = 0.0  # when she last heard her wake word or did anything: the screen lit for it
        self.reminders = 0  # how many timers and reminders are set
        self.ringing_until = 0.0  # one going off: the bell rings till then
        self.remind_now = threading.Event()  # one set, cancelled or gone off: asked again at once  # the status wanted now: the screen was opened

    def set_state(self, s: str) -> None:
        with self.lock:
            if s == "asleep":
                self.asleep = True
                return
            self.asleep = False
            if s == "muted":
                self.muted = True
                return
            self.muted = False
            if s in ("listening", "transcribing", "thinking", "consulting", "speaking"):
                self.stirred = time.monotonic()
            if s and s != self.state:
                self.state, self.since = s, time.monotonic()
                if s == "listening":
                    self.woke = time.monotonic()

    def heard(self, who: str, value: float) -> None:
        with self.lock:
            self.level[who] = (value, time.monotonic())

    def loud(self, who: str, within: float) -> float | None:
        with self.lock:
            v, at = self.level.get(who, (0.0, 0.0))
        return v if time.monotonic() - at < within else None


def ask(path: str, line: str, timeout: float = 20) -> dict:
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(timeout)
        s.connect(path)
        s.sendall(line.encode() + b"\n")
        buf = b""
        while b"\n" not in buf:
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
    return json.loads(buf.split(b"\n")[0] or b"{}")


def keep_status(m: Morgan, path: str) -> None:
    """Morgan's status, her settings and the Oracle's account: asked every half minute, every five seconds while she
    does not answer, and at once when the status screen is opened."""
    while True:
        try:
            st = ask(path, "status")
            cfg = ask(path, "admin " + json.dumps({"op": "config.get"}))
            acct = ask(path, "admin " + json.dumps({"op": "oracle.account"}), 60)
            with m.lock:
                m.status, m.config, m.status_at = st, cfg, time.time()
                m.account = acct.get("email") or cfg.get("oracleAccount") or ("signed in" if acct.get("loggedIn") else "not signed in")
            wait = 30
        except (OSError, ValueError):
            # Not answering yet (Morgan just started, and this with her) or gone a moment: asked again soon.
            with m.lock:
                m.status = {}
            wait = 5
        m.ask_now.wait(wait)
        m.ask_now.clear()


def keep_reminders(m: Morgan, path: str) -> None:
    """How many timers and reminders Morgan has set: asked every twenty seconds, and at once when one changes."""
    while True:
        try:
            n = len(ask(path, "reminders").get("reminders") or [])
            with m.lock:
                m.reminders = n
        except (OSError, ValueError):
            pass
        m.remind_now.wait(20)
        m.remind_now.clear()


def read_states(m: Morgan) -> None:
    """Morgan's state, a word a line; its end is Morgan's going, and this goes with it."""
    for line in sys.stdin:
        m.set_state(line.strip())
    os._exit(0)


def watch_levels(m: Morgan, path: str) -> None:
    """Morgan's events, for how loud: kept up, and taken up again whenever the socket goes."""
    while True:
        try:
            with socket.socket(socket.AF_UNIX) as s:
                s.connect(path)
                s.sendall(b"watch\n")
                buf = b""
                while True:
                    chunk = s.recv(4096)
                    if not chunk:
                        break
                    buf += chunk
                    *lines, buf = buf.split(b"\n")
                    for line in lines:
                        try:
                            e = json.loads(line)
                        except ValueError:
                            continue
                        if e.get("type") == "level":
                            m.heard(str(e.get("who")), float(e.get("value") or 0))
                        elif e.get("type") == "reminder":
                            # Set or cancelled: counted again. Neither: one going off — the bell rings, the screen lit.
                            if not e.get("set") and not e.get("cancelled"):
                                with m.lock:
                                    m.ringing_until = m.stirred = time.monotonic()
                                    m.ringing_until += 15
                            m.remind_now.set()
                        elif e.get("type") in ("wake", "asleep"):
                            # Her wake word, heard even asleep (when no state is told), or her waking: lit.
                            with m.lock:
                                m.stirred = time.monotonic()
        except OSError:
            pass
        time.sleep(3)


# ---------------------------------------------------------------- its own settings

ENV = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "heymorgan", "screen.env")


CLIENT = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "heymorgan", "client.json")


def device_place() -> str:
    """Where this device stays, as Morgan has it (client.json's settings, `heymorgan device place "Clinton, NJ"`)."""
    try:
        return str((json.load(open(CLIENT, encoding="utf-8")).get("settings") or {}).get("place") or "")
    except (OSError, ValueError):
        return ""


def settings() -> dict[str, str]:
    """screen.env, read afresh each time it is asked: KEY=value a line, # for a note.

        PLACE=Clinton, NJ      the weather's place, where Morgan has none for this device (`heymorgan device place`,
                               which she uses for her own weather too): a town (", state" to choose among the same
                               name), or "lat, lon"; not set either, Morgan's `home`
        UNITS=f                f or c; not set, Morgan's `weatherUnits`, else °F in the United States' time zones
        PINS=16,20,21,26       the GPIO of buttons 1 to 4, read when it starts
        SWIPE=reverse          a swipe the other way round, if the panel has it so
        TOUCH_LOG=1            each touch said in Morgan's log: where it began and ended, and what it was taken for
        CLOCK_AFTER=40         seconds with nothing done before the clock shows (the time, the day, the weather); 0, never
        DIM_AFTER=420          and before the screen goes dim on black; 0, never. Both only until chosen on the
                               status's third page
        FACE=pixel             her face drawn in blocks, as it first was; not set, an old emoticon, ":)" and its kin
        COLOR=amber            the color it starts in, until one is chosen on the status's second page (COLORS)
        STYLE=crt              and the style: pixels, dots, crt, nixie, smooth
    """
    out: dict[str, str] = {}
    try:
        for line in open(ENV, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                out[k.strip().upper()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


# ---------------------------------------------------------------- the weather

SKY = {0: "Clear", 1: "Mostly clear", 2: "Partly cloudy", 3: "Cloudy", 45: "Fog", 48: "Freezing fog",
       51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle", 56: "Freezing drizzle", 57: "Freezing drizzle",
       61: "Light rain", 63: "Rain", 65: "Heavy rain", 66: "Freezing rain", 67: "Freezing rain",
       71: "Light snow", 73: "Snow", 75: "Heavy snow", 77: "Snow grains", 80: "Showers", 81: "Showers",
       82: "Heavy showers", 85: "Snow showers", 86: "Snow showers", 95: "Thunderstorm", 96: "Thunder, hail",
       99: "Thunder, hail"}

ICONS = {
    "sun": ["    #  #    ", " #   ##   # ", "   ######   ", "  ########  ", "# ######## #", "  ########  ",
            "   ######   ", " #   ##   # ", "    #  #    "],
    "partly": ["  #  #      ", "   ###      ", "# #####     ", "  ####  ##  ", "   ## ######", "  ##########",
               " ###########", "  ######### ", "            "],
    "cloud": ["            ", "    ####    ", "   ######   ", " ##########  ", "############", "############",
              " ########## ", "            ", "            "],
    "rain": ["    ####    ", "  ########  ", " ########## ", "############", " ########## ", "            ",
             " #  #  #  # ", "#  #  #  #  ", "            "],
    "snow": ["    ####    ", "  ########  ", " ########## ", "############", " ########## ", "            ",
             " #   #   #  ", "   #   #   #", " #   #   #  "],
    "storm": ["    ####    ", "  ########  ", " ########## ", "############", " ##### #### ", "     ##     ",
              "    ##      ", "   ####     ", "     #      "],
    "fog": ["            ", "############", "            ", " ########## ", "            ", "############",
            "            ", " ########## ", "            "],
}


def icon_for(code: int) -> str:
    if code in (0, 1):
        return "sun"
    if code == 2:
        return "partly"
    if code == 3:
        return "cloud"
    if code in (45, 48):
        return "fog"
    if code in (71, 73, 75, 77, 85, 86):
        return "snow"
    if code >= 95:
        return "storm"
    return "rain"


class Weather:
    def __init__(self, m: Morgan) -> None:
        self.m = m
        self.lock = threading.Lock()
        self.now: dict | None = None
        self.error = ""
        self.place = ""

    def keep(self) -> None:
        while True:
            wait = 900
            try:
                self.fetch()
            except Exception as e:  # noqa: BLE001 — said on the screen, tried again
                with self.lock:
                    self.error = str(e)[:80]
                wait = 120
            time.sleep(wait)

    def fetch(self) -> None:
        with self.m.lock:
            cfg = dict(self.m.config)
        mine = settings()
        # Morgan's own place for this device (heymorgan device place …), so she and the screen say one place's weather;
        # else PLACE here; else her home.
        home = (device_place() or mine.get("PLACE") or str(cfg.get("home") or "")).strip()
        if not home:
            with self.lock:
                self.now, self.error = None, "No place set (PLACE in screen.env)"
            raise RuntimeError("No place set (PLACE in screen.env)")
        place = self.where(home)
        zone = str(cfg.get("timeZone") or "")
        units = (mine.get("UNITS") or str(cfg.get("weatherUnits") or "auto")).lower()
        f = units == "f" or (units == "auto" and (zone.startswith("America/") or zone.startswith("US/") or not zone))
        q = urllib.parse.urlencode({
            "latitude": f"{place['lat']:.3f}", "longitude": f"{place['lon']:.3f}", "timezone": "auto", "forecast_days": "5",
            "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
            "temperature_unit": "fahrenheit" if f else "celsius", "wind_speed_unit": "mph" if f else "kmh"})
        got = json.load(urllib.request.urlopen(f"https://api.open-meteo.com/v1/forecast?{q}", timeout=20))
        cur, day = got["current"], got["daily"]
        with self.lock:
            self.place, self.error = place["name"], ""
            self.now = {"t": round(cur["temperature_2m"]), "feels": round(cur["apparent_temperature"]),
                        "code": int(cur["weather_code"]), "wind": round(cur["wind_speed_10m"]), "windu": "mph" if f else "km/h",
                        "hi": round(day["temperature_2m_max"][0]), "lo": round(day["temperature_2m_min"][0]),
                        "rain": day["precipitation_probability_max"][0], "at": time.strftime("%-I:%M %p"),
                        "days": [{"day": time.strftime("%a", time.strptime(d, "%Y-%m-%d")), "code": int(c or 0), "hi": round(hi), "lo": round(lo),
                                  "rain": r or 0} for d, c, hi, lo, r in zip(day["time"], day["weather_code"], day["temperature_2m_max"],
                                                                         day["temperature_2m_min"], day["precipitation_probability_max"])]}

    @staticmethod
    def where(home: str) -> dict:
        """The place: "lat, lon" as it is, or a town found by Open-Meteo, as Morgan finds one (weather.mjs, geocode):
        a hundred of its name asked for, those kept that what follows a comma names (a state, by name or postal
        abbreviation, a county, a country), and of them the first with people counted — "Clinton, NJ", not Iowa's."""
        parts = [x.strip() for x in home.split(",") if x.strip()]
        try:
            if len(parts) == 2:
                return {"lat": float(parts[0]), "lon": float(parts[1]), "name": ""}
        except ValueError:
            pass
        q = urllib.parse.urlencode({"name": parts[0], "count": "100", "language": "en", "format": "json"})
        found = json.load(urllib.request.urlopen(f"https://geocoding-api.open-meteo.com/v1/search?{q}", timeout=20)).get("results") or []
        wants = [STATES.get(x.lower(), x.lower()) for x in parts[1:]]

        def says(r: dict) -> list[str]:
            return [x.lower() for x in (r.get("admin1"), r.get("admin2"), f"{r['admin2']} county" if r.get("admin2") else "",
                                        r.get("country"), r.get("country_code")) if x]
        named = [r for r in found if all(any(part == want or want in part for part in says(r)) for want in wants)]
        best = next((r for r in named if r.get("population")), named[0] if named else None)
        if not best:
            raise RuntimeError(f"No place called {home}")
        return {"lat": best["latitude"], "lon": best["longitude"], "name": best["name"]}


# US states by their postal abbreviations (weather.mjs's).
STATES = {pair[:2].lower(): pair[3:].lower() for pair in "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming".split("|")}


# ---------------------------------------------------------------- the screens


class Screens:
    FACE, MUTED, WEATHER, STATUS = 1, 2, 3, 4

    def __init__(self, m: Morgan, w: Weather, say) -> None:
        self.m, self.w, self.say = m, w, say
        self.shown = self.FACE
        self.chosen_at = time.monotonic()
        self.next_blink = time.monotonic() + random.uniform(2, 6)
        self.next_glance = time.monotonic() + random.uniform(8, 16)
        self.again = False  # a second blink to follow this one
        self.depth = 1  # how deep the smile is, and when it may change
        self.next_smile = time.monotonic() + random.uniform(3, 8)
        self.color, self.leaf = chosen("color", COLORS, "green"), 0  # the status's pages: how she is, how she looks, when it dims
        self.wear(chosen("style", STYLES, "pixels"), self.color)
        self.marks_touched: list[tuple[int, int]] = []  # the panel being learned: where the marks were felt
        self.missed = 0
        self.surprised_until = 0.0  # the block face's surprise (FACE=pixel)
        self.touched_at = time.monotonic()  # the last thing done by hand, or by her: after CLOCK_AFTER seconds, the clock
        self.dark = False  # the clock showing, resting: a touch only brings back what was there
        self.night = False  # and dim, left alone longer
        self.times_read, self.clock_after, self.dim_after = 0.0, 40.0, 420.0  # how long it is left before each, and when that was last read
        self.style = "emoticon"  # FACE: her face as an emoticon, or "pixel"
        self.quirk, self.quirk_until = "", 0.0  # a wink, now and then
        self.look, self.look_until, self.next_look = 0, 0.0, time.monotonic() + random.uniform(4, 10)  # a glance aside
        self.next_quirk = time.monotonic() + random.uniform(15, 35)
        self.waking_since = -10.0  # coming from screen 2: waking up
        self.days = False  # the weather's five days, not now

    def wear(self, style: str, color: str) -> None:
        self.drawn_in, self.color = style, color
        Picture.style = style

    def by_hand(self, act) -> None:
        """A button or a touch: the screen woken if it was dark, and nothing more; else `act`."""
        dark = self.dark or self.night
        self.touched_at, self.dark, self.night = time.monotonic(), False, False
        if not dark:
            act()

    def swipe(self, step: int) -> None:
        """A swipe: the next screen, or the one before, round and round."""
        self.choose((self.shown - 1 + step) % 4 + 1)

    def tap(self) -> None:
        self.choose(self.shown)

    def tap_touch(self, at: dict[int, int]) -> None:
        """A tap on the panel (`at`, in its own units). On the clock, or on her asleep: her face, and she listens at once, as for her wake word.
        Elsewhere, as the screen's own button pressed again."""
        resting, night = self.dark, self.night
        self.touched_at, self.dark, self.night = time.monotonic(), False, False
        if night:
            # Dim, a touch lights it and no more.
            return
        if resting or self.shown == self.MUTED:
            if self.shown != self.FACE:
                self.choose(self.FACE)  # awake, with her blink, from asleep
            self.say("press")
        elif self.shown == self.STATUS and self.leaf:
            self.tap_looks(at)
        else:
            self.tap()

    def choose(self, n: int) -> None:
        """A button, or a tap on its screen: that screen, and Morgan asleep on 2 and only on 2. Its own button again (a
        tap): on 1 talk (she listens, or stops), on 2 her face again (awake), on 3 the five days or now again, on 4
        how she looks, then when it dims, then the status again."""
        again = n == self.shown
        if again and n == self.MUTED:
            # Woken: her face, listening again.
            n, again = self.FACE, False
        if again and n == self.FACE:
            # Talk: as her button does — she listens, or, listening or speaking, stops (daemon.mjs, pressed).
            self.say("press")
        elif again and n == self.WEATHER:
            self.days = not self.days
        elif again and n == self.STATUS:
            self.leaf, self.marks_touched, self.missed = (self.leaf + 1) % 3, [], 0
        if n == self.STATUS and not again:
            # Asked afresh as it is opened, not up to half a minute old.
            self.m.ask_now.set()
            self.leaf = 0
        if n == self.WEATHER and not again:
            self.days = False
        if self.shown == self.MUTED and n == self.FACE:
            self.waking_since = time.monotonic()
        self.shown, self.chosen_at = n, time.monotonic()
        with self.m.lock:
            asleep = self.m.asleep
        if (n == self.MUTED) != asleep:
            self.say("sleep" if n == self.MUTED else "wake")

    def draw(self, now: float) -> Picture:
        with self.m.lock:
            stirred = self.m.stirred
        if stirred > self.touched_at:
            # She heard her wake word, or is doing something: her screen again, and her face if she is awake.
            self.touched_at, self.dark = stirred, False
        if now - self.times_read > 5:
            mine = settings()
            self.style = mine.get("FACE", "emoticon").lower()
            self.times_read, self.clock_after, self.dim_after = now, self.time("clock", mine, 40), self.time("dim", mine, 420)
        left = now - self.touched_at
        self.night = 0 < self.dim_after < left
        if 0 < self.clock_after < left:
            # Nothing done for a while: resting, the clock.
            self.dark = True
            p = self.clock(now)
            p.color, p.night = self.color, self.night
            self.ring(p, now, low=True)
            return p
        p = self.picture(now)
        p.color, p.night = self.color, self.night
        # Not on the weather or the status (their headings have that corner), nor while she thinks (her bubbles do).
        with self.m.lock:
            thinking = self.m.state in ("thinking", "transcribing", "consulting")
        if self.shown == self.MUTED or self.shown == self.FACE and not thinking:
            self.ring(p, now)
        return p

    @staticmethod
    def time(what: str, mine: dict[str, str], first: float) -> float:
        """Seconds left alone before the clock, or the dimming: as chosen here, else as screen.env says, else `first`."""
        for said in (kept(what), mine.get(f"{what.upper()}_AFTER", "")):
            try:
                return max(0.0, float(said))
            except ValueError:
                pass
        return first

    def ring(self, p: Picture, now: float, low: bool = False) -> None:
        """The bell, while any timer or reminder is set; rocking while one goes off."""
        with self.m.lock:
            n, ringing = self.m.reminders, now < self.m.ringing_until
        if n or ringing:
            bell(p, (1 if int(now * 6) % 2 else -1) if ringing else 0, low)

    def picture(self, now: float) -> Picture:
        with self.m.lock:
            state, since, muted, woke, asleep = self.m.state, self.m.since, self.m.muted, self.m.woke, self.m.asleep
        # Woken on the weather or the status: her face again, for the conversation.
        if self.shown in (self.WEATHER, self.STATUS) and (woke > self.chosen_at or state in ("listening", "thinking", "consulting", "speaking", "transcribing")):
            self.shown = self.FACE
        if self.shown == self.MUTED and not asleep and now - self.chosen_at > 3:
            # Woken by voice ("Hey Morgan, wake up"): her face again, waking.
            self.shown, self.waking_since = self.FACE, now
        if self.shown == self.WEATHER:
            return self.weather(now)
        if self.shown == self.STATUS:
            return self.leaf_page() if self.leaf else self.status(now)
        if self.shown == self.MUTED or muted:
            return self.asleep_emoticon(now) if self.style != "pixel" else self.asleep(now)
        if self.style != "pixel":
            return self.emote(now, state, now - since)
        return self.face(now, state, now - since)

    # ---- 1: her face

    def face(self, now: float, state: str, t: float) -> Picture:
        p = Picture(10, 1)
        if now < self.surprised_until:
            eyes_wide(p)
            mouth_oh(p)
            return p
        waking = now - self.waking_since
        if waking < 1.5:
            # Asleep, eyes half open, open, a blink, and her smile.
            if waking < 0.35:
                eyes_asleep(p)
            elif waking < 0.6:
                for e in EYES:
                    p.box(e - 1, 8, 3, 2)
            elif waking < 0.95 or waking >= 1.1:
                eyes_open(p)
            else:
                eyes_shut(p)
            if waking < 0.6:
                mouth_flat(p)
            else:
                smile(p, 0 if waking < 1.1 else 1)
            return p
        if state == "idle":
            if now >= self.next_blink + 0.15:
                # Now and then two blinks together.
                self.again = not self.again and random.random() < 0.2
                self.next_blink = now + (0.25 if self.again else random.uniform(2.5, 7))
            if now >= self.next_glance + 1.2:
                self.next_glance = now + random.uniform(8, 18)
            glance = (1 if int(self.next_glance) % 2 else -1) if now >= self.next_glance else 0
            if now >= self.next_blink:
                eyes_shut(p)
            else:
                eyes_open(p, dx=glance)
            # The smile deepens and eases by itself, a step at a time.
            if now >= self.next_smile:
                self.depth = max(0, min(2, self.depth + random.choice((-1, 1))))
                self.next_smile = now + random.uniform(3, 9)
            smile(p, self.depth)
        elif state == "listening":
            eyes_open(p, tall=5)
            mouth_small(p)
            meter(p, self.m.loud("user", 0.5) or 0.0)
        elif state in ("thinking", "transcribing", "consulting"):
            quick = state == "consulting"
            look = [(-1, -1), (0, -1), (1, -1), (0, -1)][int(t / (0.35 if quick else 0.6)) % 4]
            eyes_open(p, dx=look[0], dy=look[1])
            mouth_flat(p, dx=look[0])
            antenna(p, int(t / (0.15 if quick else 0.3)) % 4)
        elif state == "speaking":
            eyes_happy(p)
            loud = self.m.loud("morgan", 0.3)
            # No word of how loud: talking at a speaking pace all the same.
            h = round(2 + 2 * math.sin(t * 11) * math.sin(t * 3.1)) if loud is None else round(min(1.0, loud * 1.6) * 4)
            mouth_open(p, max(0, min(4, h)))
        elif state == "offline":
            p.dim = True
            eyes_crossed(p)
            mouth_flat(p)
        else:
            eyes_open(p)
            smile(p)
        return p

    # ---- 2: muted, asleep

    def emote(self, now: float, state: str, t: float) -> Picture:
        """Her face as an old emoticon: ":)" and its kin, blinking."""
        p = Picture(10, 1)
        waking = now - self.waking_since
        if waking < 1.5:
            # Eyes shut, open, a blink, and a smile.
            if waking < 0.5:
                sleeping_eyes(p)
                emoticon(p, None, "smile0")
            else:
                emoticon(p, "blink" if 0.95 <= waking < 1.1 else "eyes", "smile0" if waking < 1.1 else "smile1")
            return p
        if now >= self.next_blink + 0.15:
            self.again = not self.again and random.random() < 0.2
            self.next_blink = now + (0.25 if self.again else random.uniform(2.5, 7))
        blinking = now >= self.next_blink
        # A glance to one side and back: every so often idle, oftener while she talks.
        if state in ("idle", "listening", "speaking") and now >= self.next_look:
            self.look, self.look_until = random.choice((-1, 1)), now + random.uniform(0.7, 1.5)
            self.next_look = now + (random.uniform(1.5, 4) if state == "speaking" else random.uniform(6, 14))
        look = self.look if now < self.look_until and state in ("idle", "listening", "speaking") else 0
        if state in ("idle", "listening"):
            # Her life idle, and listening the same: listening adds the sound coming in at her sides and your loudness.
            if now >= self.next_smile:
                # Between her two gentler smiles only.
                self.depth = 1 - min(1, self.depth)
                self.next_smile = now + random.uniform(3, 9)
            if now >= self.next_quirk:
                self.quirk = "wink"
                self.quirk_until = now + (0.7 if self.quirk == "wink" else 1.5)
                self.next_quirk = now + random.uniform(20, 45)
            quirk = self.quirk if now < self.quirk_until else ""
            if quirk == "wink":
                emoticon(p, "wink", SMILES[min(1, self.depth)])
            else:
                emoticon(p, "blink" if blinking else "eyes", SMILES[min(1, self.depth)], dx=look)
            if state == "listening":
                loud = self.m.loud("user", 0.5) or 0.0
                waves(p, 2 if loud > 0.25 else 1)
                meter(p, loud)
        elif state in ("thinking", "transcribing", "consulting"):
            # Eyes up and aside, towards her thoughts; a mouth gone to one side; bubbles rising, one by one.
            quick = state == "consulting"
            emoticon(p, "blink" if blinking else "eyes", "hmm", dx=1)
            bubbles(p, int(t / (0.3 if quick else 0.6)) % 4)
        elif state == "speaking":
            # A big O and a little o in turn: by how loud she is, or at a talking pace where that is not known.
            loud = self.m.loud("morgan", 0.3)
            big = (int(t / 0.18) % 2 == 0) if loud is None else loud > 0.3
            emoticon(p, "blink" if blinking else "eyes", "oh" if big else "o", dx=look)
        elif state == "muted":
            p.dim = True
            emoticon(p, "eyes", "zip")
        elif state == "offline":
            p.dim = True
            emoticon(p, "crossed", "frown")
        else:
            emoticon(p, "blink" if blinking else "eyes", "smile1")
        return p

    def asleep_emoticon(self, now: float) -> Picture:
        p = Picture(10, 1, dim=True)
        p.low = 0  # asleep she is in the middle already
        sleeping_eyes(p)
        snoring(p)
        for k in range(2):
            phase = (now / 2.4 + k / 2) % 1
            p.sprite(25 + int(phase * 4), 10 - int(phase * 10), Z_BIG if k == 0 else Z_SMALL, 1, f"z{k}")
        return p

    def asleep(self, now: float) -> Picture:
        p = Picture(10, 1, dim=True)
        eyes_asleep(p)
        mouth_flat(p)
        # Zs drifting up and away, one after another.
        for k in range(2):
            phase = (now / 2.4 + k / 2) % 1
            # Ten rows up, half a cycle apart: five rows between them, so always a row clear.
            p.sprite(25 + int(phase * 4), 10 - int(phase * 10), Z_BIG if k == 0 else Z_SMALL, 1, f"z{k}")
        return p

    # ---- resting: the clock

    def clock(self, now: float) -> Picture:
        """The time large, the day and date, and the weather now, as a terminal left alone might show them."""
        p = Picture(2, 0)
        # The time alone, at a size "12:59" fits.
        p.centered(12, time.strftime("%-I:%M"), 5)
        p.centered(56, time.strftime("%A, %B %-d"))
        with self.w.lock:
            w = self.w.now
        if w:
            line = f"{w['t']}°  {SKY.get(w['code'], '')}"
            width = 24 + 4 + 6 * len(line)
            left = (160 - width) // 2
            p.icon(left, 74, icon_for(w["code"]), 2)
            p.text(left + 28, 80, line)
            p.centered(100, f"H {w['hi']}°  L {w['lo']}°")
        return p

    # ---- 3: the weather

    def weather(self, now: float) -> Picture:
        p = Picture(2, 0)
        with self.w.lock:
            w, err, place = self.w.now, self.w.error, self.w.place
        if w and self.days and w.get("days"):
            return self.five_days(p, w, place)
        p.text(4, 3, "WEATHER")
        if place:
            p.text(160 - 4 - 6 * min(len(place), 18), 3, place[:18])
        p.row(0, 159, 12)
        if not w:
            p.centered(50, err or "Asking...")
            if "PLACE" in err:
                p.centered(64, "~/.config/heymorgan/screen.env")
            return p
        p.icon(8, 22, icon_for(w["code"]), 4)
        deg = f"{w['t']}°"
        p.text(66, 22, deg, 5)
        p.text(66, 62, SKY.get(w["code"], "")[:15])
        p.text(66, 72, f"feels {w['feels']}°")
        p.row(0, 159, 86)
        p.text(4, 92, f"H {w['hi']}°  L {w['lo']}°")
        p.text(4, 102, f"Rain {w['rain']}%  Wind {w['wind']} {w['windu']}")
        p.text(4, 112, f"as of {w['at']}")
        return p

    def five_days(self, p: Picture, w: dict, place: str) -> Picture:
        p.text(4, 3, "5 DAYS")
        if place:
            p.text(160 - 4 - 6 * min(len(place), 18), 3, place[:18])
        p.row(0, 159, 12)
        y = 15
        for i, d in enumerate(w["days"][:5]):
            p.text(4, y + 6, "Today" if i == 0 else d["day"])
            p.icon(36, y + 1, icon_for(d["code"]), 2)
            p.text(66, y + 6, f"{d['hi']}°/{d['lo']}°")
            p.text(126, y + 6, f"{d['rain']}%")
            y += 21
        return p

    # ---- 4: status

    def status(self, now: float) -> Picture:
        p = Picture(2, 0)
        with self.m.lock:
            st, acct, state, at = dict(self.m.status), self.m.account, self.m.state, self.m.status_at
        p.text(4, 3, "STATUS")
        p.text(160 - 4 - 6 * 8, 3, time.strftime("%I:%M %p").lstrip("0").rjust(8))
        p.row(0, 159, 12)
        if not st:
            p.centered(50, "Asking Morgan...")
            return p
        linked = state != "offline"
        lines = [
            ("Server", str(st.get("server") or "?").split(":")[0].removesuffix(".local") + (" OK" if linked else " DOWN")),
            ("Device", f"{st.get('device', '?')}, {st.get('state', state)}"),
            ("Model", str(st.get("model", "?"))),
            ("Claude", str(st.get("oracle", "?"))),
            ("Account", (acct or "?").replace("_", " ")),
            ("Voice", f"{st.get('voice', '?')} ({st.get('engine', '?')})"),
            ("Wake", str(st.get("wakeWord", "?")) + (" (muted)" if st.get("muted") else "")),
        ]
        y = 17
        for k, v in lines:
            p.text(4, y, k)
            # A long value goes on under itself, never off the edge; at most two lines.
            for part in [v[i:i + 19] for i in range(0, min(len(v), 38), 19)] or [""]:
                p.text(46, y, part)
                y += 10
        p.row(0, 159, y + 1)
        y += 5
        for line in dot_facts():
            if y > 112:
                break
            p.text(4, y, line[:26])
            y += 10
        return p

    # ---- 4, again: how she looks; and again: when it dims

    # In the picture's own blocks, 2 pixels each: what to touch for what, and the two marks the panel is learned by.
    BUTTONS = {**{("style", k): (4 + 52 * (i % 3), 16 + 20 * (i // 3), 48, 17) for i, k in enumerate(STYLES)}, ("next", "Times"): (108, 36, 48, 17),
               **{("color", k): (4 + 31 * (i % 5), 60 + 29 * (i // 5), 28, 26) for i, k in enumerate(COLORS)}}
    # Seconds, and how each is said.
    TIMES = {"clock": {"40": "40s", "60": "1m", "180": "3m", "300": "5m", "0": "Off"}, "dim": {"180": "3m", "420": "7m", "600": "10m", "1800": "30m", "0": "Off"}}
    TIME_BUTTONS = {("clock", k): (4 + 31 * i, 27, 28, 18) for i, k in enumerate(TIMES["clock"])}
    TIME_BUTTONS |= {("dim", k): (4 + 31 * i, 64, 28, 18) for i, k in enumerate(TIMES["dim"])}
    TIME_BUTTONS[("next", "Back")] = (108, 97, 48, 18)
    MARKS = ((20, 20), (139, 99))

    def buttons(self) -> dict[tuple[str, str], tuple[int, int, int, int]]:
        return self.BUTTONS if self.leaf == 1 else self.TIME_BUTTONS

    def leaf_page(self) -> Picture:
        p = Picture(2, 0)
        if not kept("touch"):
            x, y = self.MARKS[len(self.marks_touched)]
            p.row(x - 7, x + 7, y)
            p.box(x, y - 7, 1, 15)
            p.centered(56, "Touch the mark")
            return p
        p.text(4, 3, "LOOK" if self.leaf == 1 else "TIMES")
        p.row(0, 159, 12)
        if self.leaf == 2:
            p.text(4, 17, "Clock after")
            p.text(4, 54, "Dim after")
        now = {"style": self.drawn_in, "color": self.color, "clock": f"{self.clock_after:.0f}", "dim": f"{self.dim_after:.0f}"}
        for (kind, name), (x, y, w, h) in self.buttons().items():
            on = name == now.get(kind)
            if kind == "color":
                p.plates.append((2 * x + 6, 2 * y + 6, 2 * w - 12, 2 * h - 12, name))
                if on:
                    self.frame(p, x, y, w, h)
                continue
            words = self.TIMES[kind][name] if kind in self.TIMES else STYLES.get(name, name)
            p.box(x, y, w, h) if on else self.frame(p, x, y, w, h)
            p.text(x + (w + 1 - 6 * len(words)) // 2, y + (h - 7) // 2, words, 1, on)
        return p

    @staticmethod
    def frame(p: Picture, x: int, y: int, w: int, h: int) -> None:
        p.box(x, y, w, 1)
        p.box(x, y + h - 1, w, 1)
        p.box(x, y, 1, h)
        p.box(x + w - 1, y, 1, h)

    def tap_looks(self, at: dict[int, int]) -> None:
        """A touch there: a mark, while the panel is being learned; else what was touched. Three in a row on nothing, and
        it is learned again: it was learned wrong."""
        raw = (at.get(0, 0), at.get(1, 0))
        known = kept("touch").split()
        if not known:
            self.marks_touched.append(raw)
            if len(self.marks_touched) == 2:
                (x0, y0), (x1, y1) = self.marks_touched
                self.marks_touched = []
                # Two touches too near each other were not of the two marks.
                if abs(x1 - x0) > 1200 and abs(y1 - y0) > 1200:
                    keep("touch", f"{x0} {y0} {x1} {y1}")
            return
        x0, y0, x1, y1 = (int(v) for v in known)
        (mx0, my0), (mx1, my1) = self.MARKS
        x, y = mx0 + (raw[0] - x0) * (mx1 - mx0) / (x1 - x0), my0 + (raw[1] - y0) * (my1 - my0) / (y1 - y0)
        # The nearest within a finger's slip of it: the panel is small.
        every = self.buttons()
        found = min(every, key=lambda k: self.off(every[k], x, y))
        if self.off(every[found], x, y) > 6:
            self.missed += 1
            if self.missed >= 3:
                keep("touch", "")
                self.missed = 0
            return
        self.missed = 0
        kind, name = found
        if kind == "next":
            self.leaf = (self.leaf + 1) % 3
            return
        if kind in self.TIMES:
            keep(kind, name)
            self.times_read = 0.0  # read again at once
            return
        self.wear(*((name, self.color) if kind == "style" else (self.drawn_in, name)))
        keep(kind, name)

    @staticmethod
    def off(box: tuple[int, int, int, int], x: float, y: float) -> float:
        """How far outside a box a place is."""
        bx, by, w, h = box
        return math.hypot(max(bx - x, 0, x - bx - w), max(by - y, 0, y - by - h))


_facts: tuple[float, list[str]] = (0.0, [])


def dot_facts() -> list[str]:
    """The Dot itself: its address, its Wi-Fi, how warm and how long up. Read again every ten seconds."""
    global _facts
    if time.time() - _facts[0] < 10:
        return _facts[1]
    ip = "?"
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))
            ip = s.getsockname()[0]
    except OSError:
        pass
    wifi = "?"
    try:
        out = subprocess.run(["nmcli", "-t", "-f", "active,ssid,signal", "dev", "wifi"], capture_output=True, text=True, timeout=5).stdout
        on = next((l.split(":") for l in out.splitlines() if l.startswith("yes:")), None)
        wifi = f"{on[1]} {on[2]}%" if on else "none"
    except (OSError, subprocess.SubprocessError):
        pass
    temp = "?"
    try:
        temp = f"{int(open('/sys/class/thermal/thermal_zone0/temp').read()) / 1000:.0f}°C"
    except (OSError, ValueError):
        pass
    up = "?"
    try:
        s = float(open("/proc/uptime").read().split()[0])
        up = f"{int(s // 86400)}d {int(s % 86400 // 3600)}h" if s >= 86400 else f"{int(s // 3600)}h {int(s % 3600 // 60)}m"
    except (OSError, ValueError):
        pass
    _facts = (time.time(), [f"{socket.gethostname()} {ip}", f"WiFi {wifi}", f"{temp}  up {up}"])
    return _facts[1]


# ---------------------------------------------------------------- the panel


class Panel:
    def __init__(self, path: str) -> None:
        self.fb = open(path, "r+b", buffering=0)
        self.stride = W * 2
        self.clear()

    def show(self, p: Picture) -> None:
        key = p.key()
        if key == self.key:
            return
        self.key = key
        f = pixels(p)
        # Only the rows that changed, those next to each other in one go.
        y = 0
        while y < H:
            at = y * self.stride
            if f[at:at + self.stride] == self.shown[at:at + self.stride]:
                y += 1
                continue
            end = y + 1
            while end < H and f[end * self.stride:(end + 1) * self.stride] != self.shown[end * self.stride:(end + 1) * self.stride]:
                end += 1
            self.fb.seek(at)
            self.fb.write(f[at:end * self.stride])
            y = end
        self.shown = f

    def clear(self) -> None:
        self.fb.seek(0)
        self.fb.write(BLACK * (W * H))
        self.shown, self.key = bytearray(W * H * 2), None


def pixels(p: Picture) -> bytearray:
    """A picture in its color, as the panel takes it (RGB565, low byte first)."""
    f, (low, high) = drawn(p), ramp(p.style, p.color, p.dim, p.night)
    out = bytearray(W * H * 2)
    out[0::2], out[1::2] = f.translate(low), f.translate(high)
    for x, y, w, h, color in [] if p.night else p.plates:
        ink, ground = COLORS[color], GROUNDS.get(color)
        for px, py, pw, ph, c in [(x, y, w, h, ground or ink)] + ([(x + w // 2 - 6, y + h // 2 - 6, 12, 12, ink)] if ground else []):
            for j in range(py, py + ph):
                out[(j * W + px) * 2:(j * W + px + pw) * 2] = rgb565(*c) * pw
    return out


# ---------------------------------------------------------------- the buttons


def buttons(pins: list[int], pressed) -> None:
    """The POD's buttons, pulled up, pressed to ground: `pressed(n)` with the button's number, 1 to 4."""
    import gpiod  # noqa: PLC0415 — only where there are buttons
    from gpiod.line import Bias, Direction, Edge  # noqa: PLC0415
    from datetime import timedelta  # noqa: PLC0415
    settings = gpiod.LineSettings(direction=Direction.INPUT, bias=Bias.PULL_UP, edge_detection=Edge.FALLING,
                                  debounce_period=timedelta(milliseconds=30))
    chip = next((f"/dev/{d}" for d in sorted(os.listdir("/dev")) if d.startswith("gpiochip")
                 and gpiod.Chip(f"/dev/{d}").get_info().label.startswith("pinctrl-")), "/dev/gpiochip0")
    # Each pin on its own: one still held by something else (a sound board's overlay) is said, and the rest work.
    free = []
    for pin in pins:
        try:
            gpiod.request_lines(chip, consumer="morgan-screen", config={pin: settings}).release()
            free.append(pin)
        except (OSError, ValueError) as e:
            print(f"screen: button {pins.index(pin) + 1} (GPIO {pin}) not free: {e}", file=sys.stderr, flush=True)
    if not free:
        return
    with gpiod.request_lines(chip, consumer="morgan-screen", config={tuple(free): settings}) as req:
        last = 0.0
        while True:
            for ev in req.read_edge_events():
                if time.monotonic() - last > 0.25:
                    last = time.monotonic()
                    pressed(pins.index(ev.line_offset) + 1)


# How far a finger goes (the panel's raw units, 0 to 4095 across) to be a swipe, and how little to be a tap.
SWIPE_MIN, TAP_MAX = 1000, 300
# A tap lasts at least this long: shorter is the panel bouncing (0.02 to 0.04 s, as it was measured). And for this long
# after a swipe, a touch is the swipe's end bouncing, not one of its own.
TAP_LEAST, BOUNCE = 0.06, 0.4


def touches(screens: "Screens") -> None:
    """The panel's touch (an ADS7846, resistive: a press, not a brush): a short touch that hardly moves is a tap; one
    that goes a quarter of the way across, a swipe. Which way across is the panel's to say: SWIPE=reverse in
    screen.env turns it round."""
    name = next((n for n in sorted(os.listdir("/sys/class/input")) if n.startswith("event")
                 and "ADS7846" in open(f"/sys/class/input/{n}/device/name").read()), None)
    if not name:
        return
    size = struct.calcsize("llHHi")
    with open(f"/dev/input/{name}", "rb") as dev:
        down, start, at, first, last, swiped = False, 0.0, {}, {}, {}, 0.0
        while True:
            _s, _us, kind, code, value = struct.unpack("llHHi", dev.read(size))
            if kind == 3 and code in (0, 1):  # where (ABS_X, ABS_Y)
                at[code] = value
            elif kind == 0 and code == 0 and down:  # a whole report (SYN_REPORT)
                # Where it began is the first whole report after the touch, not the touch's own: the panel says it is
                # touched before it says where, and the last place known then is where the finger before lifted.
                if not first:
                    first = dict(at)
                last = dict(at)
            elif kind == 1 and code == 330:  # touching (BTN_TOUCH)
                if value:
                    down, start, first, last = True, time.monotonic(), {}, {}
                    continue
                down = False
                if not first:
                    continue
                # The way the finger went most: across, by the panel's own reckoning (swapxy).
                moved = {k: last.get(k, 0) - first.get(k, 0) for k in (0, 1)}
                took = time.monotonic() - start
                what = "nothing"
                if time.monotonic() - swiped < BOUNCE:
                    # The panel lets go for a moment as a swipe ends, and is touched again: no tap, that.
                    what = "bounce"
                elif abs(moved[0]) > SWIPE_MIN and abs(moved[0]) > 1.5 * abs(moved[1]):
                    # Across only (X, as the panel is turned). A swipe left, towards lower numbers, moves on to the next.
                    step = 1 if moved[0] < 0 else -1
                    if settings().get("SWIPE", "").lower() == "reverse":
                        step = -step
                    what = f"swipe {step:+d}"
                    swiped = time.monotonic()
                    screens.by_hand(lambda: screens.swipe(step))
                elif abs(moved[0]) < TAP_MAX and abs(moved[1]) < TAP_MAX and TAP_LEAST <= took < 0.8:
                    what = "tap"
                    screens.tap_touch(last)
                if settings().get("TOUCH_LOG"):
                    print(f"screen: touch {first} -> {last}, moved {moved}, {took:.2f} s: {what}", file=sys.stderr, flush=True)


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--fb", default="/dev/fb0")
    a.add_argument("--socket", default=os.path.join(os.environ.get("XDG_RUNTIME_DIR", "/tmp"), "heymorgan.sock"))
    a.add_argument("--pins", default=settings().get("PINS") or "16,20,21,26", help="the GPIO of buttons 1 to 4, in order")
    a.add_argument("--show", choices=["face", "muted", "weather", "status", "look", "times"], help="one screen, without Morgan's states")
    a.add_argument("--state", help="her face in this state")
    a.add_argument("--style", choices=list(STYLES))
    a.add_argument("--color", choices=list(COLORS))
    a.add_argument("--demo", action="store_true", help="every face in turn")
    a.add_argument("--buttons", action="store_true", help="say which pin each press is on, and nothing else")
    args = a.parse_args()
    pins = [int(x) for x in args.pins.split(",")]

    if args.buttons:
        print(f"Press each button; watching GPIO {pins}.", flush=True)
        buttons(pins, lambda n: print(f"button on GPIO {pins[n - 1]} (now {n})", flush=True))
        return

    m = Morgan()
    out_lock = threading.Lock()

    def say(word: str) -> None:
        with out_lock:
            sys.stdout.write(word + "\n")
            sys.stdout.flush()

    w = Weather(m)
    screens = Screens(m, w, say)
    screens.wear(args.style or screens.drawn_in, args.color or screens.color)
    panel = Panel(args.fb)
    alone = bool(args.show or args.state or args.demo)
    threading.Thread(target=keep_status, args=(m, args.socket), daemon=True).start()
    threading.Thread(target=keep_reminders, args=(m, args.socket), daemon=True).start()
    # The weather once her settings are known (its place is her `home`).
    threading.Thread(target=lambda: (time.sleep(3), w.keep()), daemon=True).start()
    if args.show:
        screens.shown = {"face": 1, "muted": 2, "weather": 3, "status": 4, "look": 4, "times": 4}[args.show]
        screens.leaf = {"look": 1, "times": 2}.get(args.show, 0)
        screens.say = lambda _w: None
    if args.state:
        m.set_state(args.state)
    elif args.demo:
        def demo() -> None:
            for s in ["idle", "listening", "thinking", "consulting", "speaking", "offline", "muted"] * 100:
                m.set_state(s)
                for _ in range(40):
                    if s == "listening":
                        m.heard("user", random.random())
                    time.sleep(0.1)
        threading.Thread(target=demo, daemon=True).start()
    if not alone:
        threading.Thread(target=read_states, args=(m,), daemon=True).start()
        threading.Thread(target=watch_levels, args=(m, args.socket), daemon=True).start()
    if not args.show:
        def run_buttons() -> None:
            try:
                buttons(pins, lambda n: screens.by_hand(lambda: screens.choose(n)))
            except Exception as e:  # noqa: BLE001 — the screen still shows; said once
                print(f"screen: no buttons: {e}", file=sys.stderr, flush=True)
        threading.Thread(target=run_buttons, daemon=True).start()

        def run_touches() -> None:
            try:
                touches(screens)
            except Exception as e:  # noqa: BLE001 — the buttons still work; said once
                print(f"screen: no touch: {e}", file=sys.stderr, flush=True)
        threading.Thread(target=run_touches, daemon=True).start()
    try:
        while True:
            now = time.monotonic()
            panel.show(screens.draw(now))
            time.sleep(max(0.0, 0.07 - (time.monotonic() - now)))
    except KeyboardInterrupt:
        panel.clear()


if __name__ == "__main__":
    main()
