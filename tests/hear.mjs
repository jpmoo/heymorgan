#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// `hear` with `turns` (protocol 1.18): three made-up people speaking one after another, with no pause between, heard as
// three turns, each with its words and a voiceprint of its own. The speech is Kokoro's and is never played; nothing is
// recorded. On a Morgan of its own, with this machine's own speech (whisper, Kokoro and the voice model must be here).
//
//   node tests/hear.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { SHARE } from "../env.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const trial = mkdtempSync(join(tmpdir(), "morgan-hear-"));
const socket = join(trial, "morgan.sock");
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && more ? `: ${more}` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const config = join(trial, "config.json");
writeFileSync(config, JSON.stringify({
  wakeWord: null, interruptWord: null, engine: "piper", hotkey: null, echoCancel: false, record: "sleep 100", followUpSeconds: 0, folders: [], sight: [],
  ollama: { url: "http://127.0.0.1:9", model: "fake", keepAlive: "1m" }, router: false,
}));
writeFileSync(join(trial, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
const env = { ...process.env, HEYMORGAN_SOCKET: socket, HEYMORGAN_ROLE: "local", HEYMORGAN_CLIENT_FILE: "/nonexistent", HEYMORGAN_CONFIG: config, HEYMORGAN_MEMORY: join(trial, "memory"), HEYMORGAN_KEY_FILE: join(trial, "key") };
const command = (line) => new Promise((resolve, reject) => {
  const client = connect(socket);
  let answer = "";
  client.on("connect", () => client.write(`${line}\n`));
  client.on("data", (chunk) => { answer += chunk; });
  client.on("error", reject);
  client.on("end", () => { try { resolve(JSON.parse(answer)); } catch { resolve({ raw: answer }); } });
});

rmSync(socket, { force: true });
const daemon = spawn(process.execPath, ["daemon.mjs"], { cwd: root, env, stdio: ["ignore", openSync(join(trial, "daemon.log"), "a"), openSync(join(trial, "daemon.log"), "a")] });
for (let i = 0; i < 80 && !existsSync(socket); i++) await sleep(250);
if (!existsSync(socket)) { console.error(readFileSync(join(trial, "daemon.log"), "utf8").slice(-1500)); process.exit(1); }

// The sound: three voices, 24 kHz brought to 16, set end to end with a fifth of a second between.
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");
const model = join(SHARE, "kokoro-multi-lang-v1_0");
const tts = new sherpa.OfflineTts({ model: { kokoro: { model: join(model, "model.onnx"), voices: join(model, "voices.bin"), tokens: join(model, "tokens.txt"),
  dataDir: join(model, "espeak-ng-data"), dictDir: join(model, "dict"), lexicon: join(model, "lexicon-us-en.txt") }, numThreads: 4, provider: "cpu" }, maxNumSentences: 1 });
const said = [[3, "The buses are late again this week, and the parents have started to call the office."],
  [16, "I can ask the company for a new schedule, but they will want a month to change it."],
  [11, "Let us put it on the agenda for Monday and decide then."]];
const sound = Buffer.concat(said.map(([sid, text]) => {
  const { samples } = tts.generate({ text, sid, speed: 1 });
  const out = Buffer.alloc((Math.floor(samples.length / 1.5) + 3200) * 2);
  for (let i = 0; i < Math.floor(samples.length / 1.5); i++) {
    const at = i * 1.5, whole = Math.floor(at), part = at - whole;
    out.writeInt16LE(Math.round(((samples[whole] ?? 0) * (1 - part) + (samples[whole + 1] ?? 0) * part) * 20000), i * 2);
  }
  return out;
}));
const alike = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

try {
  const began = Date.now();
  const got = await command(`hear ${JSON.stringify({ pcm: sound.toString("base64"), turns: true })}`);
  console.log(`     ${(sound.length / 32000).toFixed(1)} s heard in ${((Date.now() - began) / 1000).toFixed(1)} s`);
  check("three turns", got.ok && got.turns?.length === 3, JSON.stringify(got).slice(0, 400));
  const words = (got.turns ?? []).map((turn) => turn.text);
  check("each with its own words", /buses/i.test(words[0]) && /schedule/i.test(words[1]) && !/buses/i.test(words[1]) && /Monday/i.test(words[2]), JSON.stringify(words));
  check("in order, covering all of it", Math.abs((got.turns ?? []).reduce((s, turn) => s + turn.seconds, 0) - sound.length / 32000) < 0.1
    && got.turns.every((turn, i) => !i || turn.at > got.turns[i - 1].at));
  check("each its own voiceprint", got.turns.every((turn) => turn.vector?.length) && alike(got.turns[0].vector, got.turns[1].vector) < 0.5 && alike(got.turns[1].vector, got.turns[2].vector) < 0.5);
  const whole = await command(`hear ${JSON.stringify({ pcm: sound.toString("base64") })}`);
  check("not asked for turns: the whole of it, as before", whole.ok && !whole.turns && whole.vector?.length && /buses/i.test(whole.text) && /Monday/i.test(whole.text));
  const word = await command(`hear ${JSON.stringify({ pcm: sound.subarray(0, 32000).toString("base64"), turns: true })}`);
  check("a second of sound: one turn", word.ok && word.turns?.length === 1, JSON.stringify(word).slice(0, 200));
} finally {
  daemon.kill("SIGTERM");
  await sleep(300);
  rmSync(trial, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
