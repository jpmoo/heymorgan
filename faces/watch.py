#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
"""
The camera watched, for Morgan (daemon.mjs, "what the camera sees"): who comes and goes, and what has changed.

  watch.py <camera>          /dev/video0, or a film to read in its place (tests)

Two pictures a second, held only in memory: nothing is written anywhere. What it says, one line of JSON each:

  {"type": "arrived", "id": 3, "prints": [[…128 numbers…], …], "still": "<jpeg, base64>"}
  {"type": "left", "id": 3, "stayed": 412}                seconds in view
  {"type": "changed", "before": "<jpeg>", "still": "<jpeg>"}  something in the room, not a person moving about
  {"type": "glance", "still": "<jpeg>"}                   now and then, while someone is there
  {"type": "busy", "on": true}                            another program has the camera: let go of until it is done
  {"type": "dark", "on": true}                            nothing but black for some seconds: a shutter, or a camera stuck
  {"type": "still", "still": "<jpeg>"}                    asked for, by the line `still` on its input

A face is one person's for as long as it is followed, and is told of once seen well a few times over some seconds: a
picture on a passing screen, or someone going by the door, is not an arrival. Left is a while without the face, since
people look away.
"""
from __future__ import annotations

import base64
import ctypes
import glob
import json
import os
import select
import subprocess
import sys
import threading
import time

import numpy as np

W, H, RATE = 1280, 720, 2
#: A face told of: followed this many seconds, seen well this many times, at least so wide, no more turned than this.
STAYED_S, TIMES, WIDE, TURN = 3, 4, 48, 0.55
#: Without its face this long, a person has left.
GONE_S = 45
#: Two prints of one face are at least this alike; less, and it is another face in the same place.
SAME = 0.35
#: Blocks of the picture, compared for what has changed; how much of one's light, and how many of them, count.
BLOCK, LIGHT, SOME, MOST = 40, 0.16, 0.03, 0.5
#: Still this long before the room is looked at; changes told no oftener than this; and a glance, with someone there.
STILL_S, CHANGED_S, GLANCE_S = 6, 300, 1500


def blocks(picture: np.ndarray) -> np.ndarray:
    """The picture's light, block by block, apart from how bright the whole is: a lamp, or the sun going in, is not a change."""
    g = picture[::4, ::4, 1].astype(np.float32)
    n = BLOCK // 4
    b = g[:g.shape[0] // n * n, :g.shape[1] // n * n].reshape(g.shape[0] // n, n, g.shape[1] // n, n).mean((1, 3))
    return b / max(float(np.median(b)), 12.0)


class Watcher:
    """What is made of the pictures, one at a time, each with its moment: what there is to tell."""

    def __init__(self, faces, jpeg) -> None:
        self.faces, self.jpeg = faces, jpeg
        self.people: list[dict] = []
        self.count = 0
        self.last = None  # the blocks of the picture before
        self.moved_at = self.looked_at = self.glanced_at = self.changed_at = None
        self.room = None  # the room as it last stood still: (blocks, where people were, its jpeg)

    def see(self, picture: np.ndarray, t: float) -> list[dict]:
        out: list[dict] = []
        now = blocks(picture)
        if self.last is None:
            self.moved_at, self.glanced_at, self.changed_at, self.looked_at = t, t, t - CHANGED_S, None
        moved = self.last is None or float((np.abs(now - self.last) > LIGHT).mean()) > 0.004
        self.last = now
        if moved:
            self.moved_at = t
        if moved or self.looked_at is None or t - self.looked_at >= 2:
            self.looked_at = t
            self.follow(picture, t)
        for p in self.people:
            if not p["told"] and p["seen"] - p["since"] >= STAYED_S and len(p["prints"]) >= TIMES:
                p["told"] = True
                out.append({"type": "arrived", "id": p["id"], "prints": [[round(float(x), 4) for x in v] for v in p["prints"]], "still": self.jpeg(picture)})
        for p in [p for p in self.people if t - p["seen"] > (GONE_S if p["told"] else 4)]:
            self.people.remove(p)
            if p["told"]:
                out.append({"type": "left", "id": p["id"], "stayed": round(p["seen"] - p["since"])})
        if t - self.moved_at >= STILL_S:
            self.stood(picture, now, t, out)
        if any(p["told"] for p in self.people):
            if t - self.glanced_at >= GLANCE_S:
                self.glanced_at = t
                out.append({"type": "glance", "still": self.jpeg(picture)})
        else:
            self.glanced_at = t
        return out

    def follow(self, picture: np.ndarray, t: float) -> None:
        left = list(self.people)
        for face in self.faces.find(picture):
            x, y, w, h = face["box"]
            near = [p for p in left if t - p["seen"] < 6 and abs(p["box"][0] - x) < 1.5 * w and abs(p["box"][1] - y) < 1.5 * h]
            p = min(near, key=lambda p: abs(p["box"][0] - x) + abs(p["box"][1] - y), default=None)
            good = w >= WIDE and self.faces.turned(face["points"]) <= TURN
            # Known well already: nothing more to learn, and its print is not worked out again at each picture.
            vector = self.faces.print_of(picture, face) if good and (p is None or len(p["prints"]) < 2 * TIMES) else None
            if vector is not None:
                if p and p["prints"] and alike(p["prints"], vector) < SAME:
                    p = None
                # Someone who looked away, or went across the room, is picked up again by their face.
                if p is None:
                    p = max((q for q in left if q["prints"] and alike(q["prints"], vector) >= SAME + 0.1), key=lambda q: alike(q["prints"], vector), default=None)
            elif p is None and good is False and w < WIDE:
                continue  # too far off to say anything of
            if p is None:
                self.count += 1
                p = {"id": self.count, "since": t, "prints": [], "told": False}
                self.people.append(p)
            else:
                left.remove(p)
            p["box"], p["seen"] = face["box"], t
            if vector is not None:
                p["prints"].append(vector)

    def stood(self, picture: np.ndarray, now: np.ndarray, t: float, out: list[dict]) -> None:
        """The room, still: has anything in it changed since it last was, people and where they sit aside?"""
        people = np.zeros(now.shape, bool)
        for p in self.people:
            x, y, w, h = (v / BLOCK for v in p["box"])
            # A face, and the body under it.
            people[max(int(y - h), 0):, max(int(x - 1.5 * w), 0):int(x + 2.5 * w) + 1] = True
        if self.room is None:
            self.room = (now, people, self.jpeg(picture))
            return
        before, there, was = self.room
        aside = people | there
        # How bright it is by the room alone: a pale shirt in front of it made all the rest look darker.
        seen = ~aside
        level = float(np.median(now[seen] / np.maximum(before[seen], 0.05))) if seen.any() else 1.0
        far = np.abs(now / max(level, 0.05) - before) > LIGHT
        share = float(far[seen].mean()) if seen.any() else 0.0
        if share > MOST:
            self.room = (now, people, self.jpeg(picture))  # the camera itself was moved, or the lamp put out
        elif share > SOME and t - self.changed_at >= CHANGED_S:
            self.changed_at = t
            still = self.jpeg(picture)
            out.append({"type": "changed", "before": was, "still": still})
            self.room = (now, people, still)


def alike(prints: list, vector: np.ndarray) -> float:
    return float(np.mean([np.dot(p, vector) for p in prints]))


def jpeg(picture: np.ndarray) -> str:
    """The picture, smaller, as a JPEG: made in memory, by ffmpeg."""
    h, w = picture.shape[:2]
    got = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-i", "-",
                          "-vf", "scale=960:-2", "-frames:v", "1", "-q:v", "4", "-f", "mjpeg", "-"], input=picture.tobytes(), capture_output=True, timeout=10)
    return base64.b64encode(got.stdout).decode()


def others(camera: str, mine: set[int]) -> bool:
    """Whether a program of the user's has the camera open: a call, or a picture being taken. The sound and video service, which serves others, is not one."""
    for fd in glob.glob("/proc/[0-9]*/fd/*"):
        try:
            if os.readlink(fd) != camera:
                continue
            pid = int(fd.split("/")[2])
            with open(f"/proc/{pid}/comm", encoding="utf-8") as f:
                if pid not in mine and not f.read().startswith(("pipewire", "wireplumber", "v4l2-relay")):
                    return True
        except (OSError, ValueError):
            continue
    return False


def opens(camera: str) -> int:
    """Told by the kernel of each opening of the camera (inotify), for it to be let go of at once; -1 where it cannot be."""
    libc = ctypes.CDLL(None, use_errno=True)
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    return fd if fd >= 0 and libc.inotify_add_watch(fd, os.fsencode(camera), 0x20) >= 0 else -1  # IN_OPEN


def main() -> int:
    camera = sys.argv[1]
    live = camera.startswith("/dev/")
    import faces as F
    found = F.Faces()
    found.turned = F.turned
    watcher = Watcher(found, jpeg)
    wanted = threading.Event()
    child: subprocess.Popen | None = None
    busy, resting, opening = threading.Event(), threading.Event(), threading.Event()

    def say(event: dict) -> None:
        print(json.dumps(event), flush=True)

    def hear() -> None:
        for line in sys.stdin:
            if line.strip() == "still":
                wanted.set()
        # Morgan is gone: so is this, and the camera's light with it.
        if child:
            child.kill()
        os._exit(0)

    def yielding() -> None:
        # Another program asking for it gets it: only one can have the camera, and one refused may not ask twice. So it
        # is let go of as soon as it is opened, and who did is looked at after; taken up again once nobody has it.
        fd, free_at = opens(camera), 0.0
        while True:
            asked = bool(select.select([fd], [], [], 3)[0]) if fd >= 0 else time.sleep(3)
            if asked:
                os.read(fd, 65536)
                # Its own opening, as it starts.
                if child and not opening.is_set():
                    child.kill()
                    resting.set()
                    free_at = time.monotonic() + 5
            taken = others(camera, {os.getpid(), child.pid if child else 0})
            if taken and not busy.is_set():
                busy.set()
                if child:
                    child.kill()
            elif not taken and busy.is_set():
                busy.clear()
            if not taken and time.monotonic() >= free_at:
                resting.clear()

    threading.Thread(target=hear, daemon=True).start()
    if live:
        threading.Thread(target=yielding, daemon=True).start()
    told = dark = False
    failures = 0
    while True:
        if busy.is_set():
            if not told:
                told = True
                say({"type": "busy", "on": True})
            time.sleep(1)
            continue
        if resting.is_set():
            time.sleep(0.2)
            continue
        if told:
            told = False
            say({"type": "busy", "on": False})
        opening.set()
        # By the clock here: the relay's own jumps as it starts, which ffmpeg filled with the first, black picture over and over.
        source = ["-f", "v4l2", "-use_wallclock_as_timestamps", "1", "-i", camera] if live else ["-i", camera]
        child = subprocess.Popen(["ffmpeg", "-loglevel", "error", *source, "-an", "-vf",
                                  f"fps={RATE},scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2",
                                  "-pix_fmt", "bgr24", "-f", "rawvideo", "-"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
        n = black = 0
        while True:
            raw = child.stdout.read(W * H * 3)
            if len(raw) < W * H * 3:
                break
            opening.clear()
            n += 1
            # The first are dark while the camera settles.
            if live and n <= 2 * RATE:
                continue
            picture = np.frombuffer(raw, np.uint8).reshape(H, W, 3)
            # Even a dark room has some light and noise in it: this is no picture at all.
            black = black + 1 if live and picture[::16, ::16].max() < 4 else 0
            if black == 10 * RATE or (dark and not black):
                dark = bool(black)
                say({"type": "dark", "on": dark})
            if wanted.is_set():
                wanted.clear()
                say({"type": "still", "still": jpeg(picture)})
            for event in watcher.see(picture, time.monotonic() if live else n / RATE):
                say(event)
        child.wait()
        child = None
        if not live:
            return 0
        if not busy.is_set() and not resting.is_set():
            failures = 0 if n > 20 else failures + 1
            if failures >= 5:
                print("the camera gives no picture", file=sys.stderr)
                return 1
            time.sleep(2 * failures + 1)


if __name__ == "__main__":
    sys.exit(main())
