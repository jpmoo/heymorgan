#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// `voice.list` says whether Kokoro is where speech is made: on a brain whose speech is a service's, as that service
// says, whatever is on the brain's own disk. The service is made up; no sound is made.
//
//   node tests/kokoro.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const up = { stt: true, tts: true, voiceprints: true, voice: "af_heart", rate: 24000 };

async function asked(status) {
  const trial = mkdtempSync(join(tmpdir(), "morgan-kokoro-"));
  const socket = join(trial, "morgan.sock");
  const service = createServer((_request, response) => { response.writeHead(status ? 200 : 503, { "Content-Type": "application/json" }); response.end(JSON.stringify(status ?? {})); });
  await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve));
  writeFileSync(join(trial, "config.json"), JSON.stringify({ engine: "kokoro", hotkey: null, folders: [], sight: [], router: false,
    speechUrl: `http://127.0.0.1:${service.address().port}`, ollama: { url: "http://127.0.0.1:9", model: "fake", keepAlive: "1m" } }));
  writeFileSync(join(trial, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
  // No speech models of its own: an empty home.
  const env = { ...process.env, HOME: trial, XDG_DATA_HOME: join(trial, "share"), HEYMORGAN_SOCKET: socket, HEYMORGAN_ROLE: "server", PORT: "0", HEYMORGAN_CLIENT_FILE: "/nonexistent",
    HEYMORGAN_CONFIG: join(trial, "config.json"), HEYMORGAN_MEMORY: join(trial, "memory"), HEYMORGAN_KEY_FILE: join(trial, "key") };
  let log = "";
  const daemon = spawn(process.execPath, ["daemon.mjs"], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] });
  daemon.stderr.on("data", (text) => { log += text; });
  for (let i = 0; i < 80 && !existsSync(socket); i++) await sleep(100);
  await sleep(700);
  const answer = await new Promise((resolve) => {
    const client = connect(socket);
    let text = "";
    client.on("connect", () => client.write('admin {"op":"voice.list"}\n'));
    client.on("data", (chunk) => { text += chunk; });
    client.on("error", (error) => resolve({ error: `${error.message}\n${log.slice(-600)}` }));
    client.on("end", () => resolve(JSON.parse(text)));
  });
  daemon.kill("SIGTERM");
  service.close();
  await sleep(200);
  rmSync(trial, { recursive: true, force: true });
  return answer;
}

const cases = [
  ["the service says it has it", { ...up, engine: "kokoro", kokoro: true }, true],
  ["the service says it has not", { ...up, engine: "piper", kokoro: false }, false],
  ["one from before it could say, speaking with it", { ...up, engine: "kokoro" }, true],
  ["one from before, speaking with Piper instead", { ...up, engine: "piper" }, false],
  ["not answering: not said to be missing", null, true],
];
const answers = await Promise.all(cases.map(([, status]) => asked(status)));
cases.forEach(([name, , want], i) => {
  const ok = answers[i].kokoroInstalled === want;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${JSON.stringify(answers[i]).slice(0, 700)}`}`);
});
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
