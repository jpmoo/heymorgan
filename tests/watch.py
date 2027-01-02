#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
"""What the camera's watcher makes of a room (faces/watch.py), with made-up pictures and faces: no camera, and no models.  python3 tests/watch.py"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "faces"))
import watch  # noqa: E402

rng = np.random.default_rng(1)
ROOM = np.repeat(np.repeat(rng.integers(40, 200, (18, 32, 3), np.uint8), 40, 0), 40, 1)


def unit(v):
    return v / np.linalg.norm(v)


ANN, BEN = unit(rng.normal(size=128)), unit(rng.normal(size=128))


class Made:
    """Faces where the test says they are."""
    def __init__(self):
        self.now = []
        self.worked = 0

    def find(self, _picture):
        return [{"box": list(box), "points": None, "who": who, "turn": turn} for who, box, turn in self.now]

    def turned(self, _points):
        return 0

    def print_of(self, _picture, face):
        self.worked += 1
        return unit(face["who"] + rng.normal(size=128) * 0.04)


def run(steps, rate=2):
    """steps: (seconds, faces, picture). What was told, each with its moment."""
    made = Made()
    w, t, told = watch.Watcher(made, lambda _p: "jpeg"), 0.0, []
    for seconds, faces, picture in steps:
        made.now = faces
        # A few pictures of it, each with noise of its own, taken in turn: to make one for every moment is most of the time.
        noisy = [np.clip(picture.astype(np.int16) + rng.integers(-3, 4, picture.shape, np.int8), 0, 255).astype(np.uint8) for _ in range(7)]
        for _ in range(int(seconds * rate)):
            told += [(round(t), e) for e in w.see(noisy[round(t * rate) % len(noisy)], t)]
            t += 1 / rate
    return told, made


def kinds(told):
    return [e["type"] for _, e in told]


at = (ANN, (600, 200, 90, 110), 0)
told, made = run([(10, [], ROOM), (20, [at], ROOM), (60, [], ROOM)])
assert kinds(told) == ["arrived", "left"], told
assert told[0][1]["id"] == told[1][1]["id"] and len(told[0][1]["prints"]) >= 4 and told[1][1]["stayed"] >= 17
assert made.worked <= 8, "a face known well is not worked out again at each picture"

# Someone going by, a face too far off, and one looking away for half a minute: nothing told of them.
assert kinds(run([(5, [], ROOM), (2, [at], ROOM), (20, [], ROOM)])[0]) == []
assert kinds(run([(20, [(ANN, (600, 200, 30, 36), 0)], ROOM)])[0]) == []
assert kinds(run([(10, [at], ROOM), (30, [], ROOM), (10, [(ANN, (200, 300, 90, 110), 0)], ROOM)])[0]) == ["arrived"]

# Two people; and one taking another's chair, who is someone else.
ben = (BEN, (200, 200, 80, 100), 0)
assert kinds(run([(10, [at, ben], ROOM)])[0]) == ["arrived", "arrived"]
told = run([(10, [at], ROOM), (60, [(BEN, (600, 200, 90, 110), 0)], ROOM)])[0]
assert kinds(told) == ["arrived", "arrived", "left"] and told[0][1]["id"] == told[2][1]["id"], told

# Something set down in the room is a change; a lamp is not, nor is the camera being moved, nor the person in front.
box = ROOM.copy()
box[400:640, 900:1160] = 255
told = run([(20, [], ROOM), (20, [], box)])[0]
assert kinds(told) == ["changed"], told
assert kinds(run([(20, [], ROOM), (20, [], (ROOM * 0.6).astype(np.uint8))])[0]) == []
assert kinds(run([(20, [], ROOM), (20, [], ROOM[:, ::-1])])[0]) == []
body = ROOM.copy()
body[310:, 540:760] = 250
told = run([(20, [at], ROOM), (20, [at], body)])[0]
assert kinds(told) == ["arrived"], told
# Told of once, and no oftener than every five minutes.
assert kinds(run([(20, [], ROOM), (20, [], box), (20, [], ROOM), (20, [], box)])[0]) == ["changed"]
# A glance now and then, only with someone there.
assert kinds(run([(1600, [at], ROOM)], rate=1)[0]) == ["arrived", "glance"]
assert kinds(run([(1600, [], ROOM)], rate=1)[0]) == []
print("ok   who comes and goes, and what has changed")
