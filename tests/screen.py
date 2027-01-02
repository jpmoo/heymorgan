#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
"""The Dot's screen (pi/screen.py) with no panel: every page in every style and color, and its looks chosen by touch.

    python3 tests/screen.py
"""
import os
import sys
import tempfile
import time
from pathlib import Path

os.environ["XDG_STATE_HOME"] = os.environ["XDG_CONFIG_HOME"] = tempfile.mkdtemp()
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "pi"))
import screen as S  # noqa: E402

m, said = S.Morgan(), []
w = S.Weather(m)
w.now = {"t": -8, "feels": 31, "code": 2, "wind": 12, "windu": "mph", "hi": 40, "lo": 22, "rain": 30, "at": "7:01 PM",
         "days": [{"day": "Fri", "code": c, "hi": 4, "lo": -2, "rain": 20} for c in (0, 2, 45, 73, 95)]}
m.status, m.reminders = {"server": "a:1", "state": "idle"}, 1
s = S.Screens(m, w, said.append)
S._facts = (time.time() + 999, ["a", "b", "c"])
for style in S.STYLES:
    for color in S.COLORS:
        s.wear(style, color)
        now = time.monotonic()
        pages = [s.emote(now, state, t / 3) for state in ("idle", "listening", "thinking", "speaking", "offline", "muted") for t in (1, 3, 7)]
        pages += [s.asleep_emoticon(now), s.clock(now), s.weather(now), s.five_days(S.Picture(2, 0), w.now, "X"), s.status(now), s.look_page(), s.face(now, "idle", 1)]
        for p in pages:
            p.color = color
            s.ring(p, now, low=p.cell == 2)
            f = S.pixels(p)
            assert len(f) == S.W * S.H * 2 and len(set(f)) > 1, (style, color)

# The status, its second page, and the panel learned there: one that feels across and down the other way round.
s.wear("pixels", "green")
feel = lambda x, y: {0: 3600 - 20 * x, 1: 400 + 25 * y}  # noqa: E731
mid = lambda k: (s.BUTTONS[k][0] + s.BUTTONS[k][2] / 2, s.BUTTONS[k][1] + s.BUTTONS[k][3] / 2)  # noqa: E731
s.choose(4)
assert s.shown == 4 and not s.looks
s.tap_touch(feel(80, 60))
assert s.looks and s.color == "green"
s.tap_touch(feel(20, 20))
s.tap_touch(feel(22, 21))  # twice on the one mark: not learned
assert not S.kept("touch")
for mark in s.MARKS:
    s.tap_touch(feel(*mark))
assert S.kept("touch")
s.tap_touch(feel(*mid(("style", "nixie"))))
s.tap_touch(feel(*mid(("color", "paper"))))
assert (s.drawn_in, s.color, S.kept("style"), S.kept("color")) == ("nixie", "paper", "nixie", "paper")
again = S.Screens(m, w, said.append)
assert (again.drawn_in, again.color) == ("nixie", "paper")
s.tap_touch(feel(*mid(("back", ""))))
assert s.shown == 4 and not s.looks
s.choose(4)
assert s.looks
s.choose(4)
assert not s.looks
# Learned wrong: three touches on nothing, and it asks again.
s.choose(4)
for _ in range(3):
    s.tap_touch(feel(150, 5))
assert not S.kept("touch") and s.looks
s.swipe(1)
assert s.shown == 1 and said == []
s.choose(4)
assert not s.looks
print("ok")
