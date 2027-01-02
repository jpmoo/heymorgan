# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
"""
Faces in a picture, and what makes each one that person's: 128 numbers, much the same for one person and different for
another, as a voiceprint is (speaker.mjs). Two small models from OpenCV's collection, YuNet (finds them) and SFace
(tells them apart), run on this machine's processor; no picture leaves it for this.
"""
from __future__ import annotations

import os

import numpy as np
import onnxruntime

HERE = os.environ.get("HEYMORGAN_FACES", os.path.expanduser("~/.local/share/heymorgan/faces"))
FIND, TELL = "face_detection_yunet_2023mar.onnx", "face_recognition_sface_2021dec.onnx"
#: YuNet takes a square this size (fixed in the model).
SIDE = 640
#: Where SFace wants the eyes, the nose and the corners of the mouth, in its 112 by 112.
WANTED = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]], np.float64)


def _session(name: str, threads: int):
    o = onnxruntime.SessionOptions()
    # Beside everything else the machine is doing: never every core, and not spinning between pictures.
    o.intra_op_num_threads, o.inter_op_num_threads = threads, 1
    o.add_session_config_entry("session.intra_op.allow_spinning", "0")
    o.log_severity_level = 3
    return onnxruntime.InferenceSession(os.path.join(HERE, name), o, providers=["CPUExecutionProvider"])


def resized(picture: np.ndarray, w: int, h: int) -> np.ndarray:
    """Made this size, each new pixel blended from the four it falls between."""
    H, W = picture.shape[:2]
    if (W, H) == (w, h):
        return picture
    return sampled(picture, *np.meshgrid((np.arange(w) + 0.5) * W / w - 0.5, (np.arange(h) + 0.5) * H / h - 0.5))


def sampled(picture: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """The picture's colors at these places; black outside it."""
    H, W = picture.shape[:2]
    inside = (x > -1) & (y > -1) & (x < W) & (y < H)
    x, y = np.clip(x, 0, W - 1), np.clip(y, 0, H - 1)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    x1, y1 = np.minimum(x0 + 1, W - 1), np.minimum(y0 + 1, H - 1)
    fx, fy = (x - x0)[..., None], (y - y0)[..., None]
    p = picture.astype(np.float32)
    out = (p[y0, x0] * (1 - fx) + p[y0, x1] * fx) * (1 - fy) + (p[y1, x0] * (1 - fx) + p[y1, x1] * fx) * fy
    return (out * inside[..., None]).astype(np.float32)


def straightened(points: np.ndarray) -> np.ndarray:
    """The turn, size and place that bring a face's five points nearest to WANTED's (Umeyama): 2 by 3, from the picture to the 112 square."""
    a, b = points.mean(0), WANTED.mean(0)
    p, q = points - a, WANTED - b
    u, s, vt = np.linalg.svd(q.T @ p / len(p))
    d = np.array([1.0, np.sign(np.linalg.det(u) * np.linalg.det(vt))])
    r = u @ np.diag(d) @ vt
    scale = (s * d).sum() / p.var(0).sum()
    return np.hstack([scale * r, (b - scale * r @ a)[:, None]])


class Faces:
    def __init__(self, threads: int = 2) -> None:
        self.finds, self.tells = _session(FIND, threads), _session(TELL, threads)

    def find(self, picture: np.ndarray, sure: float = 0.8) -> list[dict]:
        """Every face in a picture (height, width, blue-green-red), the largest first: { box: [x, y, w, h], points, sure }."""
        H, W = picture.shape[:2]
        k = SIDE / max(H, W)
        w, h = round(W * k), round(H * k)
        square = np.zeros((SIDE, SIDE, 3), np.float32)
        square[:h, :w] = resized(picture, w, h)
        names = [o.name for o in self.finds.get_outputs()]
        got = dict(zip(names, self.finds.run(None, {self.finds.get_inputs()[0].name: square.transpose(2, 0, 1)[None]})))
        found = []
        for stride in (8, 16, 32):
            across = SIDE // stride
            score = np.sqrt(np.clip(got[f"cls_{stride}"][0, :, 0], 0, 1) * np.clip(got[f"obj_{stride}"][0, :, 0], 0, 1))
            for i in np.nonzero(score >= sure)[0]:
                col, row = i % across, i // across
                dx, dy, dw, dh = got[f"bbox_{stride}"][0, i]
                bw, bh = np.exp(dw) * stride, np.exp(dh) * stride
                cx, cy = (col + dx) * stride, (row + dy) * stride
                points = (got[f"kps_{stride}"][0, i].reshape(5, 2) + [col, row]) * stride
                found.append({"box": [float(v) / k for v in (cx - bw / 2, cy - bh / 2, bw, bh)], "points": points.astype(np.float64) / k, "sure": float(score[i])})
        kept: list[dict] = []
        for face in sorted(found, key=lambda f: -f["sure"]):
            if all(overlap(face["box"], other["box"]) < 0.3 for other in kept):
                kept.append(face)
        return sorted(kept, key=lambda f: -f["box"][2] * f["box"][3])

    def print_of(self, picture: np.ndarray, face: dict) -> np.ndarray:
        """What makes this face that person's: 128 numbers, of length 1."""
        m = straightened(face["points"])
        back = np.linalg.inv(np.vstack([m, [0, 0, 1]]))
        x, y = np.meshgrid(np.arange(112), np.arange(112))
        crop = sampled(picture, back[0, 0] * x + back[0, 1] * y + back[0, 2], back[1, 0] * x + back[1, 1] * y + back[1, 2])
        # SFace was taught on red-green-blue.
        got = self.tells.run(None, {self.tells.get_inputs()[0].name: crop[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32)})[0][0]
        return got / (np.linalg.norm(got) or 1)


def overlap(a: list[float], b: list[float]) -> float:
    w = min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0])
    h = min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1])
    both = max(w, 0) * max(h, 0)
    return both / (a[2] * a[3] + b[2] * b[3] - both or 1)


def turned(points: np.ndarray) -> float:
    """How far a face is turned from the camera: 0 straight on, 1 in profile, by where the nose stands between the eyes."""
    left, right, nose = points[0], points[1], points[2]
    span = np.linalg.norm(right - left) or 1
    along = float(np.dot(nose - left, right - left) / span**2)
    return min(abs(along - 0.5) * 2, 1.0)
