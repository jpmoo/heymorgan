#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Timers by a button (protocol 1.31): set, put off, brought nearer, and what cannot be. No model, microphone or speech.
//
//   node tests/timers.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const trial = mkdtempSync(join(tmpdir(), "morgan-timers-"));
const socket = join(trial, "morgan.sock"), config = join(trial, "config.json");
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && more ? `: ${more}` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
writeFileSync(config, JSON.stringify({ wakeEngine: "transcribe", engine: "piper", hotkey: null, echoCancel: false, record: "sleep 1000", folders: [], sight: [], ollama: { url: "http://127.0.0.1:9", model: "fake", keepAlive: "1m" }, router: false }));
writeFileSync(join(trial, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
const env = { ...process.env, HEYMORGAN_SOCKET: socket, HEYMORGAN_ROLE: "local", HEYMORGAN_CLIENT_FILE: join(trial, "client.json"), HEYMORGAN_CONFIG: config, HEYMORGAN_MEMORY: join(trial, "memory"), HEYMORGAN_KEY_FILE: join(trial, "key") };
const ask = (op, args) => new Promise((resolve, reject) => {
  const client = connect(socket);
  let answer = "";
  client.on("connect", () => client.write(`admin ${JSON.stringify({ op, args })}\n`));
  client.on("data", (chunk) => { answer += chunk; });
  client.on("error", reject);
  client.on("end", () => resolve(JSON.parse(answer)));
});

const daemon = spawn(process.execPath, ["daemon.mjs"], { cwd: join(dirname(fileURLToPath(import.meta.url)), ".."), env, stdio: "ignore" });
try {
  for (let i = 0; i < 80 && !existsSync(socket); i++) await sleep(100);
  await sleep(500);
  const near = (at, now, seconds) => Math.abs(at - now - seconds * 1000) < 1500;
  const set = await ask("reminders.add", { seconds: 600, text: "  the\ntea " });
  const one = set.reminders?.[0];
  check("set, ten minutes off, its words on one line", set.ok && near(one.at, set.now, 600) && one.text === "the tea", JSON.stringify(set));
  const later = await ask("reminders.move", { id: one.id, seconds: 60 });
  check("put off a minute", near(later.reminders[0].at, later.now, 660));
  const sooner = await ask("reminders.move", { id: one.id, seconds: -300 });
  check("brought nearer", near(sooner.reminders[0].at, sooner.now, 360));
  check("one of no length is refused", (await ask("reminders.add", { seconds: 0 })).ok === false && (await ask("reminders.add", { seconds: "soon" })).ok === false);
  const none = await ask("reminders.move", { id: "", seconds: 0 });
  check("one that is not there is said to be gone", none.ok === false && /no longer set/.test(none.error), JSON.stringify(none));
  check("only the one is set, and it is cancelled", (await ask("reminders.list")).reminders.length === 1 && (await ask("reminders.cancel", { id: one.id })).reminders.length === 0);
} finally {
  daemon.kill("SIGTERM");
  await sleep(300);
  rmSync(trial, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
