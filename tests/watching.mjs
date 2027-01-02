#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// The camera, watched (protocol 1.32), through a whole daemon: off until turned on, held, by the battery; "Who is that?",
// its answer and the card it is tied to; a remark, and when there is none. The camera's watcher, the model, Talaris, the
// microphone and the speaker are all made up: nothing is seen, heard or said.
//
//   node tests/watching.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const trial = mkdtempSync(join(tmpdir(), "morgan-watching-"));
const socket = join(trial, "morgan.sock");
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && more ? `: ${more}` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const program = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); chmodSync(path, 0o755); };

// The watcher: says what is put in a file, until its input is shut.
const events = join(trial, "events");
writeFileSync(events, "");
program(join(trial, "faces/venv/bin/python"), `#!/bin/sh\ntail -n 0 -f ${events} & t=$!\ncat >/dev/null\nkill $t\n`);
for (const model of ["face_detection_yunet_2023mar.onnx", "face_recognition_sface_2021dec.onnx"]) writeFileSync(join(trial, "faces", model), "");
program(join(trial, "bin/fake-mic"), "#!/bin/sh\nexec sleep 1000\n");
writeFileSync(join(trial, "camera"), "");
const supply = (name, files) => { mkdirSync(join(trial, "power", name), { recursive: true }); for (const [file, text] of Object.entries(files)) writeFileSync(join(trial, "power", name, file), `${text}\n`); };
const plug = (on) => { supply("AC", { type: "Mains", online: on ? 1 : 0 }); supply("BAT0", { type: "Battery", capacity: 80, status: on ? "Charging" : "Discharging" }); };
plug(true);

// Talaris, with two people called Lorraine.
program(join(trial, "talaris.mjs"), `import { createInterface } from "node:readline";
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); if (m.id === undefined) return;
  if (m.method === "initialize") say(m.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
  else if (m.method === "tools/list") say(m.id, { tools: [{ name: "talaris_find", description: "find", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }, { name: "calendar_events", description: "events", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
  else if (m.method === "tools/call" && m.params.name === "calendar_events") { const t = new Date(Date.now() + 5 * 60000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); say(m.id, { content: [{ type: "text", text: "Calendar today:\\n- all day — Somebody's birthday [x]\\n- " + t + " — Budget review @ Room 4 [Work]" }] }); }
  else if (m.method === "tools/call") say(m.id, { content: [{ type: "text", text: "- Lorraine Leddy (person) [e_1]\\n- Lorraine Kim (person) [e_2]\\n- Jeff Moore (person) [e_9]" }] });
  else say(m.id, {}); });`);

// The model: what it reads of an answer, and what it would remark.
let worth = true, asked = [], chats = [], chatTimes = [];
const ollama = createServer((request, response) => {
  let body = "";
  request.on("data", (d) => { body += d; }).on("end", () => {
    const r = JSON.parse(body || "{}"), system = r.messages?.[0]?.content ?? "", user = r.messages?.at(-1)?.content ?? "";
    let content = "Hm.";
    if (system.includes("asked its user who")) { const said = user.split("Said back: ")[1]; content = JSON.stringify({ kind: "name", name: said.replace(/^That's |\.$/g, "") }); }
    else if (r.format?.properties?.remark) { asked.push({ user, pictures: r.messages.at(-1).images.length }); content = JSON.stringify({ sees: "a box", worth, remark: "That's a big box." }); }
    else if (r.format?.properties?.say) { chats.push(user); chatTimes.push(Date.now()); content = JSON.stringify({ say: "What's the first thing you ever roasted?" }); }
    else if (r.format) content = "{}";
    response.end(JSON.stringify({ message: { role: "assistant", content }, embeddings: [[1, 0]], done: true }) + "\n");
  });
}).listen(0, "127.0.0.1");
await new Promise((resolve) => ollama.on("listening", resolve));

const config = join(trial, "config.json");
writeFileSync(config, JSON.stringify({
  userName: "Jeff Moore", wakeWord: "Hey Morgan", wakeEngine: "transcribe", engine: "piper", hotkey: null, echoCancel: false, record: "fake-mic", play: "cat >/dev/null", followUpSeconds: 0, folders: [], sight: ["camera"],
  camera: join(trial, "camera"), ollama: { url: `http://127.0.0.1:${ollama.address().port}`, model: "fake", keepAlive: "1m" }, mcpServers: { talaris: { command: process.execPath, args: [join(trial, "talaris.mjs")], allow: "all" } },
}));
writeFileSync(join(trial, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
const env = { ...process.env, PATH: `${join(trial, "bin")}:${process.env.PATH}`, HEYMORGAN_SOCKET: socket, HEYMORGAN_ROLE: "local", HEYMORGAN_CLIENT_FILE: join(trial, "client.json"), HEYMORGAN_POWER: join(trial, "power"),
  HEYMORGAN_FACES: join(trial, "faces"), HEYMORGAN_CONFIG: config, HEYMORGAN_MEMORY: join(trial, "memory"), HEYMORGAN_KEY_FILE: join(trial, "key") };
const command = (line) => new Promise((resolve, reject) => {
  const client = connect(socket);
  let answer = "";
  client.on("connect", () => client.write(`${line}\n`)).on("data", (chunk) => { answer += chunk; }).on("error", reject);
  client.on("end", () => { try { resolve(JSON.parse(answer)); } catch { resolve({ raw: answer }); } });
});
const admin = (op, args = {}) => command(`admin ${JSON.stringify({ op, args })}`);

let daemon, log = "", told = [];
async function start() {
  rmSync(socket, { force: true });
  daemon = spawn(process.execPath, ["daemon.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  daemon.stderr.on("data", (text) => { log += text; });
  daemon.stdout.on("data", (text) => { log += text; });
  for (let i = 0; i < 80 && !existsSync(socket); i++) await sleep(100);
  const follow = connect(socket, () => follow.write("watch\n"));
  let rest = "";
  follow.on("error", () => {}).on("data", (d) => { rest += d; const lines = rest.split("\n"); rest = lines.pop(); told.push(...lines.filter(Boolean).map((l) => JSON.parse(l))); });
  await sleep(2000);
}
const stop = () => new Promise((resolve) => { daemon.on("exit", resolve); daemon.kill("SIGTERM"); });
const watchers = () => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(events); } catch { return false; } }).length;
const until = async (ok, ms = 6000) => { for (let i = 0; i < ms / 50 && !ok(); i++) await sleep(50); return ok(); };
const tell = (event) => appendFileSync(events, JSON.stringify(event) + "\n");
const said = () => told.filter((e) => e.type === "assistant").map((e) => e.text);
let seed = 3;
const face = () => { const v = Array.from({ length: 128 }, () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; }), n = Math.hypot(...v); return v.map((x) => x / n); };
const jeff = Array(4).fill(face()), lorraine = Array(4).fill(face());
const idle = () => command("stop").then(() => sleep(150));

try {
  await start();
  let now = (await admin("client.get")).watching;
  check("off until it is turned on", now.on === false && now.why === "off" && now.camera && now.ready && watchers() === 0, JSON.stringify(now));
  now = (await admin("client.watch", { on: true })).watching;
  check("turned on, it is watched", now.watching && now.why === null && await until(() => watchers() === 1), JSON.stringify(now));

  tell({ type: "arrived", id: 1, prints: jeff, still: "aa" });
  check("the first face is asked after as the user", await until(() => said().at(-1) === "Is that you, Jeff?"), said().at(-1));
  check("and then she listens", await until(() => told.some((e) => e.type === "state" && e.state === "listening"), 9000));
  await command("say Yes.");
  check("known", await until(() => said().at(-1) === "Hello, Jeff. I'll know you now."), said().at(-1));
  await idle();

  // A change in the room, with the user there alone: one remark, and not another soon after.
  tell({ type: "changed", before: "aa", still: "bb" });
  check("something changed is remarked on", await until(() => said().at(-1) === "That's a big box."), said().at(-1));
  check("from before and after", asked.at(-1)?.pictures === 2, JSON.stringify(asked));
  await idle();
  const count = said().length;
  tell({ type: "changed", before: "aa", still: "bb" });
  await sleep(700);
  check("seldom", said().length === count && asked.length === 1);

  tell({ type: "busy", on: true });
  check("another program has the camera", await until(() => told.at(-1)?.type === "watching" && told.at(-1).why === "busy"), JSON.stringify(told.at(-1)));
  tell({ type: "busy", on: false });
  tell({ type: "dark", on: true });
  check("nothing but black", await until(() => told.at(-1)?.type === "watching" && told.at(-1).why === "dark") && watchers() === 1, JSON.stringify(told.at(-1)));
  tell({ type: "dark", on: false });
  await sleep(300);

  check("held: the watcher is gone", (await command("camera off hold")).why === "held" && await until(() => watchers() === 0));
  check("and back", (await command("camera on hold")).watching && await until(() => watchers() === 1));
  plug(false);
  await command("camera on hold");
  check("on battery, not watched", (await command("camera")).why === "battery" && await until(() => watchers() === 0));
  check("unless it is to be", (await admin("client.watch", { plugged: false })).watching.watching === true);
  plug(true);

  await stop();
  check("nobody left holding the camera", await until(() => watchers() === 0, 4000));
  told = [];
  await start();
  check("on again after a restart", (await command("camera")).watching === true && watchers() === 1);
  const faces = (await admin("faces.list")).faces;
  check("the face kept, and its card", faces?.length === 1 && faces[0].name === "Jeff Moore" && faces[0].person === "e_9" && !("prints" in faces[0]), JSON.stringify(faces));
  check("no face is on the disk to be read", readdirSync(join(trial, "memory/faces")).every((f) => !readFileSync(join(trial, "memory/faces", f), "utf8").includes("prints")));

  tell({ type: "arrived", id: 1, prints: jeff, still: "aa" });
  tell({ type: "arrived", id: 2, prints: lorraine, still: "aa" });
  check("someone else is asked about", await until(() => said().at(-1) === "Who is that?"), said().at(-1));
  await command("say That's Lorraine.");
  check("which Lorraine", await until(() => said().at(-1) === "Lorraine Leddy, or Lorraine Kim?"), said().at(-1));
  await command("say That's Lorraine Leddy.");
  check("tied to their card", await until(() => said().at(-1) === "Got it. I'll know Lorraine next time.") && (await admin("faces.list")).faces.some((f) => f.person === "e_1"), said().at(-1));
  await idle();
  tell({ type: "glance", still: "aa" });
  await sleep(600);
  check("nothing of what the user is at, with company", asked.length === 1);

  await command("incognito on");
  const before = said().length;
  tell({ type: "arrived", id: 3, prints: Array(4).fill(face()), still: "aa" });
  await sleep(700);
  check("incognito, nobody is asked about", said().length === before, said().at(-1));
  const gone = (await admin("faces.list")).faces.find((f) => f.person === "e_1");
  await command("incognito off");
  check("a face forgotten", (await admin("faces.forget", { id: gone.id })).faces.length === 1);

  // A musing, what is coming up, and a word now and then: only to the user, seen to be there. Noon, wherever this is run.
  await stop();
  const zone = 12 - new Date().getUTCHours();
  Object.assign(env, { TZ: `Etc/GMT${zone > 0 ? "-" : "+"}${Math.abs(zone)}`, HEYMORGAN_LOOK_AFTER: "400", HEYMORGAN_CHAT_APART: "2500" });
  await admin("client.watch", {}).catch(() => {});
  told = [];
  await start();
  await admin("client.watch", { events: false, chat: false });
  check("no musing said to an empty room", (await command("mention It looks like you're working on the budget.")).said === false && !said().length);
  tell({ type: "arrived", id: 1, prints: jeff, still: "aa" });
  await sleep(400);
  await command("camera quiet");
  check("nor while snoozed", (await command("mention It looks like you're working on the budget.")).said === false);
  await command("camera quiet off");
  check("a musing said", (await command("mention It looks like you're working on the budget.")).said === true && said().at(-1) === "It looks like you're working on the budget.");
  await idle();
  await admin("client.watch", { events: true });
  await command("camera quiet off");
  check("what is coming up", await until(() => /^Don't forget, you have Budget review at \d/.test(said().at(-1))), said().at(-1));
  await idle();
  const reminders = said().length;
  await sleep(1200);
  check("once", said().length === reminders, said().at(-1));
  await admin("client.watch", { chat: true });
  await command("camera quiet off");
  check("a question now and then", await until(() => said().at(-1) === "What's the first thing you ever roasted?", 9000), said().at(-1));
  check("and she listens for the answer", await until(() => told.at(-1)?.state === "listening" || told.slice(-6).some((e) => e.state === "listening"), 9000));
  await idle();
  await until(() => chats.length > 1, 9000);
  check("not taken up, she waits twice as long", chatTimes[1] - chatTimes[0] >= 5000, String(chatTimes[1] - chatTimes[0]));
  check("and knows what she asked before", chats.at(-1).includes("- What's the first thing you ever roasted?"));
  await idle();
  tell({ type: "arrived", id: 2, prints: Array(4).fill(face()), still: "aa" });
  await until(() => said().at(-1) === "Who is that?");
  await idle();
  check("no musing in company", (await command("mention It looks like you're working on the budget.")).said === false);
} finally {
  await stop();
  if (failed) console.log(log.split("\n").slice(-25).join("\n"));
  rmSync(trial, { recursive: true, force: true });
  ollama.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
