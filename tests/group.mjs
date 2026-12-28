#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// `group` (protocol 1.26): news stories sorted into events by the chat model, for Talaris's headlines. On a Morgan of its own — its
// own folder and socket, never a client of the real server — with a stand-in
// model server that says what it was asked.
//
//   node tests/group.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const trial = mkdtempSync(join(tmpdir(), "morgan-group-"));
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
  const group = (stories) => command(`group ${JSON.stringify({ stories })}`);
  const some = [{ title: "Ferry\nsinks", text: "x".repeat(300) }, { title: "Search for ferry" }, { title: "Cup final" }, { title: "Ferry firm fined" }];

  says = { events: ["  Ferry sinks "], stories: [{ story: 1, event: 1 }, { story: 2, event: 1 }, { story: 3, event: 0 }, { story: 4, event: 7 }, { story: 9, event: 1 }] };
  const a = await group(some);
  check("each story's event, in order; an event or a story there is not, left unsaid", a.ok && a.model === "fake" && JSON.stringify([a.events, a.stories]) === JSON.stringify([["Ferry sinks"], [1, 1, 0, null]]), JSON.stringify(a));
  const told = asked.at(-1);
  check("one line a story, numbered, cut", told.messages[1].content.split("\n").length === 4 && told.messages[1].content.startsWith(`1. Ferry sinks — ${"x".repeat(200)}\n2. Search for ferry\n`), told.messages[1].content);
  check("not thinking, and the same each time", told.think === false && told.options.temperature === 0);

  says = "no json";
  const odd = await group(some);
  check("something else from the model: said", !odd.ok && /something else/.test(odd.error ?? ""), JSON.stringify(odd));
  const one = await group(some.slice(0, 1)), many = await group(Array.from({ length: 81 }, () => some[0]));
  check("2 to 80 stories", !one.ok && !many.ok && /2 to 80/.test(many.error ?? ""), JSON.stringify(many));
  const bad = await command("group not json");
  check("not JSON: said", !bad.ok && /group wants JSON/.test(bad.error ?? ""));
} finally {
  daemon.kill("SIGTERM");
  ollama.close();
  await sleep(300);
  rmSync(trial, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
