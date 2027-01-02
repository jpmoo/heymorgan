#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
# What knowing faces needs, put in one folder: ONNX Runtime in a Python of its own, and two models from OpenCV's
# collection, YuNet (MIT) and SFace (Apache 2.0), each checked against what it was when this was written.
#   sh faces/install.sh [folder]
set -eu
to=${1:-$HOME/.local/share/heymorgan/faces}
mkdir -p "$to"
cd "$to"
[ -x venv/bin/python ] || python3 -m venv venv
venv/bin/python -c 'import onnxruntime, numpy' 2>/dev/null || venv/bin/pip install -q 'onnxruntime>=1.30,<2' >&2
get() {
  echo "$3  $2" | sha256sum -c --status 2>/dev/null && return
  curl -sSfL -o "$2.part" "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/$1/$2"
  echo "$3  $2.part" | sha256sum -c --status || { rm -f "$2.part"; echo "$2 is not the file expected" >&2; exit 1; }
  mv "$2.part" "$2"
}
get face_detection_yunet face_detection_yunet_2023mar.onnx 8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4
get face_recognition_sface face_recognition_sface_2021dec.onnx 0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79
