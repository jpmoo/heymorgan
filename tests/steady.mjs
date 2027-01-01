#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// A steady noise that begins while Morgan listens (a fan) does not hold a turn open: taken for the room's own, and the
// turn ended. The microphone is made up (this file, run with "noise"); nothing is recorded or played.
//
//   node tests/steady.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "noise") {
  // A second of a quiet room, then a fan, 16 kHz 16-bit mono, 30 ms at a time.
  let n = 0;
  setInterval(() => {
    const loud = n++ < 33 ? 20 : 3000, frame = Buffer.alloc(960);
    for (let i = 0; i < 960; i += 2) frame.writeInt16LE(Math.round((Math.random() * 2 - 1) * loud), i);
    process.stdout.write(frame);
  }, 30);
  process.stdout.on("error", () => process.exit(0));
} else {
  const me = fileURLToPath(import.meta.url), trial = mkdtempSync(join(tmpdir(), "morgan-steady-")), socket = join(trial, "morgan.sock");
  const config = join(trial, "config.json"), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  writeFileSync(config, JSON.stringify({
    wakeWord: null, interruptWord: null, engine: "piper", hotkey: null, echoCancel: false, record: `node ${me} noise`, followUpSeconds: 0, folders: [], sight: [],
    ollama: { url: "http://127.0.0.1:9", model: "fake", keepAlive: "1m" }, router: false,
  }));
  writeFileSync(join(trial, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
  const daemon = spawn("node", [join(dirname(me), "..", "daemon.mjs")], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HEYMORGAN_SOCKET: socket, HEYMORGAN_ROLE: "local", HEYMORGAN_CLIENT_FILE: "/nonexistent", HEYMORGAN_CONFIG: config, HEYMORGAN_MEMORY: join(trial, "memory"), HEYMORGAN_KEY_FILE: join(trial, "key") } });
  let said = "";
  daemon.stderr.on("data", (d) => { said += d; });
  const states = [];
  let began = 0, ended = 0;
  const link = (line, each) => { const c = connect(socket); c.on("error", () => {}); c.on("connect", () => c.write(`${line}\n`)); c.on("data", each); return c; };
  for (let i = 0; i < 40 && !said.includes("listening on"); i++) await sleep(250);
  let rest = "";
  const watch = link("watch", (d) => {
    rest += d;
    const lines = rest.split("\n");
    rest = lines.pop();
    for (const e of lines.map((l) => { try { return JSON.parse(l); } catch { return {}; } })) {
      if (e.type !== "state") continue;
      states.push(e.state);
      if (e.state === "listening") began = Date.now();
      else if (began && !ended) ended = Date.now();
    }
  });
  await sleep(500);
  link("toggle", () => {});
  for (let i = 0; i < 60 && !ended; i++) await sleep(250);
  const took = ended ? (ended - began) / 1000 : Infinity;
  const ok = began && took > 2 && took < 10;
  console.log(`${ok ? "ok  " : "FAIL"} a fan starting up ends the turn: ${took} s (${states.join(", ")})`);
  watch.destroy();
  daemon.kill();
  rmSync(trial, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}
