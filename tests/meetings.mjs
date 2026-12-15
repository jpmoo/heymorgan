#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Meetings kept (protocol 1.25, `meeting`'s keep, drop and kept): sealed, kept again in place, let go of, through a
// restart; brought back unasked to a turn about one, and not to one about something else; found by search_conversations.
// On a Morgan of its own — its own folder and socket — with a stand-in model server: an embedding is which of a few
// subjects a text names, so what is like what is known.
//
//   node tests/meetings.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const trial = mkdtempSync(join(tmpdir(), "morgan-meetings-"));
const socket = join(trial, "morgan.sock");
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && more ? `: ${more}` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- the stand-in model server
const SUBJECTS = ["bus", "budget", "garden", "lunch"];
const embedding = (text) => { const t = text.toLowerCase(); return [...SUBJECTS.map((s) => (t.includes(s) ? 1 : 0)), 0.05]; };
const fill = (schema) => {
  if (schema?.enum) return schema.enum[0];
  if (schema?.type === "object") return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, value]) => [key, fill(value)]));
  return { boolean: false, string: "", integer: 0, number: 0, array: [] }[Array.isArray(schema?.type) ? schema.type[0] : schema?.type] ?? null;
};
const turns = []; // every message of every turn the model was given, as one text
let toolSaid = "";
const reply = (message) => ({ model: "fake", message: { role: "assistant", ...message }, done: true });
const ollama = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    const send = (value) => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(value)); };
    if (request.url === "/api/embed") return send({ embeddings: JSON.parse(body).input.map(embedding) });
    if (request.url !== "/api/chat") return send({ models: [] });
    const ask = JSON.parse(body);
    if (ask.format) return send(reply({ content: JSON.stringify(fill(ask.format)) }));
    if (!ask.stream) return send(reply({ content: "done" }));
    turns.push(ask.messages.map((m) => String(m.content ?? "")).join("\n"));
    const last = ask.messages.at(-1);
    const user = String(ask.messages.findLast((m) => m.role === "user")?.content ?? "").split("\n")[0];
    let message = { content: "An answer." };
    if (last.role === "tool") toolSaid = String(last.content ?? "");
    else if (user.includes("USE-SEARCH")) message = { content: "", tool_calls: [{ function: { name: "search_conversations", arguments: { query: "garden plot" } } }] };
    response.write(JSON.stringify(reply(message)) + "\n");
    response.end();
  });
});
await new Promise((resolve) => ollama.listen(0, "127.0.0.1", resolve));

const config = join(trial, "config.json");
writeFileSync(config, JSON.stringify({
  wakeWord: null, interruptWord: null, tts: null, engine: "piper", hotkey: null, echoCancel: false, record: "sleep 100", followUpSeconds: 0, folders: [], sight: [],
  ollama: { url: `http://127.0.0.1:${ollama.address().port}`, model: "fake", keepAlive: "1m" }, embedModel: "fake-embed", router: false, recallScore: 0.58,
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
let daemon = null;
async function start() {
  rmSync(socket, { force: true });
  daemon = spawn(process.execPath, ["daemon.mjs"], { cwd: root, env, stdio: ["ignore", openSync(join(trial, "daemon.log"), "a"), openSync(join(trial, "daemon.log"), "a")] });
  for (let i = 0; i < 80 && !existsSync(socket); i++) await sleep(250);
  if (!existsSync(socket)) { console.error(readFileSync(join(trial, "daemon.log"), "utf8").slice(-1500)); process.exit(1); }
}
const stop = () => new Promise((resolve) => { daemon.once("exit", resolve); daemon.kill("SIGTERM"); });
async function say(text) {
  await command(`type ${text}`);
  await sleep(150);
  for (let i = 0; i < 80; i++) { if ((await command("status")).state === "idle") break; await sleep(150); }
  await sleep(150);
}
const files = (dir) => readdirSync(dir).flatMap((name) => { const p = join(dir, name); return statSync(p).isDirectory() ? files(p) : [p]; });
const meeting = (op, rest = {}) => command(`meeting ${JSON.stringify({ op, ...rest })}`);

await start();
try {
  const at = new Date(2027, 2, 3, 9).getTime();
  const k = await meeting("keep", { id: "met-1", at, title: "Central Staff", people: ["Tina Ponce", "Matt Sams"], text: "The bus routes change in spring; Tina has them. BUSDECIDED" });
  check("kept, and embedded", k.ok && k.id === "met-1" && k.embedded === true, JSON.stringify(k));
  await meeting("keep", { id: "met-2", at: at + 86_400_000, title: "Grounds", people: [], text: "The garden plot goes behind the gym. GARDENPLOT" });
  const again = await meeting("keep", { id: "met-1", at, title: "Central Staff", people: ["Tina Ponce"], text: "The bus routes change in spring; Tina has them, and Matt the budget. BUSAGAIN" });
  let kept = await meeting("kept");
  check("kept again in place, not twice", again.ok && kept.meetings.length === 2 && kept.meetings.find((m) => m.id === "met-1").people.join() === "Tina Ponce", JSON.stringify(kept));
  check("no text in the list", !JSON.stringify(kept).includes("BUSAGAIN"));
  const sealed = files(join(trial, "memory")).filter((f) => f.endsWith("meetings.sealed"));
  check("sealed on disk", sealed.length === 1 && !readFileSync(sealed[0], "utf8").includes("BUSAGAIN"));
  check("no id, nothing kept", !(await meeting("keep", { text: "x" })).ok);
  check("nothing to keep, nothing kept", !(await meeting("keep", { id: "met-3", text: " " })).ok);

  await say("What did we decide about the bus routes?");
  check("a turn about one: shown it, as approved", turns.at(-1).includes("From meetings the user had") && turns.at(-1).includes("BUSAGAIN") && turns.at(-1).includes("Central Staff (with Tina Ponce)"), turns.at(-1).slice(-800));
  check("and not the other", !turns.at(-1).includes("GARDENPLOT"));
  await say("Tell me a joke about lunch");
  check("a turn about something else: none shown", !turns.at(-1).includes("From meetings the user had"));
  await say("USE-SEARCH where does it go");
  check("search_conversations finds a meeting", toolSaid.includes("A meeting:") && toolSaid.includes("GARDENPLOT"), toolSaid.slice(0, 400));

  await stop();
  await start();
  kept = await meeting("kept");
  check("through a restart", kept.ok && kept.meetings.length === 2 && kept.meetings.every((m) => m.embedded), JSON.stringify(kept));
  const d = await meeting("drop", { id: "met-1" });
  kept = await meeting("kept");
  check("dropped: gone", d.ok && d.dropped === 1 && kept.meetings.map((m) => m.id).join() === "met-2", JSON.stringify(kept));
  await say("What did we decide about the bus routes?");
  check("dropped: never shown again", !turns.at(-1).includes("BUSAGAIN"));
} finally {
  await stop();
  ollama.close();
  rmSync(trial, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
