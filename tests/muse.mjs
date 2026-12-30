#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// `muse` (protocol 1.28): which of a few things the user keeps a page in front of them is, for Talaris's Musings. On a Morgan of its own — its
// own folder and socket, never a client of the real server — with a stand-in
// model server that says what it was asked.
//
//   node tests/muse.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const trial = mkdtempSync(join(tmpdir(), "morgan-muse-"));
const socket = join(trial, "morgan.sock");
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && more ? `: ${more}` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- the stand-in model server: says what it was told to
const asked = [];
let says = "";
const ollama = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    response.setHeader("Content-Type", "application/json");
    if (request.url !== "/api/chat") return response.end(JSON.stringify({ models: [] }));
    asked.push(JSON.parse(body));
    response.end(JSON.stringify({ message: { content: typeof says === "string" ? says : JSON.stringify(says) } }));
  });
});
await new Promise((resolve) => ollama.listen(0, "127.0.0.1", resolve));

const config = join(trial, "config.json");
writeFileSync(config, JSON.stringify({
  wakeWord: null, interruptWord: null, tts: null, engine: "piper", hotkey: null, echoCancel: false, record: "sleep 100", followUpSeconds: 0, folders: [], sight: [],
  ollama: { url: `http://127.0.0.1:${ollama.address().port}`, model: "fake", keepAlive: "1m" }, embedModel: "brain-embed", router: false,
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

try {
  const muse = (o) => command(`muse ${JSON.stringify(o)}`);
  const at = { title: "Port\nplan", what: "presentation", site: "docs.example.com", text: "w".repeat(7000), choices: [{ kind: "task", title: "Draft the plan", about: "Port" }, { kind: "project", title: "Harbor" }] };

  says = { which: 2, why: "  It names the harbor. " };
  const a = await muse(at);
  check("the one it is, and why", a.ok && a.model === "fake" && a.which === 2 && a.why === "It names the harbor.", JSON.stringify(a));
  const told = asked.at(-1), said = told.messages[1].content;
  check("the choices numbered, the words cut", said.startsWith("The list:\n1. Task: Draft the plan (Port)\n2. Project: Harbor\n") && said.includes('user, a presentation: "Port plan", at docs.example.com') && said.includes("w".repeat(6000)) && !said.includes("w".repeat(6001)), said.slice(0, 200));
  check("not thinking, and the same each time", told.think === false && told.options.temperature === 0);

  says = { which: 0, why: "nothing fits" };
  const none = await muse(at);
  check("none: and no why", none.ok && none.which === 0 && none.why === "", JSON.stringify(none));
  says = { which: 3, why: "x" };
  check("one there is not: none", (await muse(at)).which === 0);
  says = "no json";
  const odd = await muse(at);
  check("something else from the model: said", !odd.ok && /something else/.test(odd.error ?? ""), JSON.stringify(odd));
  const no = await muse({ ...at, choices: [] }), many = await muse({ ...at, choices: Array.from({ length: 13 }, () => at.choices[0]) });
  check("1 to 12 choices", !no.ok && !many.ok && /1 to 12/.test(many.error ?? ""), JSON.stringify(many));
  const bad = await command("muse not json");
  check("not JSON: said", !bad.ok && /muse wants JSON/.test(bad.error ?? ""));
} finally {
  daemon.kill("SIGTERM");
  ollama.close();
  await sleep(300);
  rmSync(trial, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
