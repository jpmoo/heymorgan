#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// Whether a device listens (protocol 1.30): stopped, its microphone and echo canceller are gone; kept over a restart;
// held for now only; and by the battery. The microphone, the canceller and the battery are made up: nothing is heard.
//
//   node tests/listening.mjs
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const trial = mkdtempSync(join(tmpdir(), "morgan-listening-"));
const socket = join(trial, "morgan.sock");
let failed = 0;
const check = (name, ok, more = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && more ? `: ${more}` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Programs of its own by the names Morgan calls: silence for a microphone, and a canceller that only waits.
const bin = join(trial, "bin");
mkdirSync(bin);
const program = (name, text) => { writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`); chmodSync(join(bin, name), 0o755); };
program("pw-cli", "exec cat >/dev/null");
program("fake-mic", "exec sleep 1000");
program("pw-dump", "echo '[]'");
program("wpctl", "exit 1");
const power = join(trial, "power");
const supply = (name, files) => { mkdirSync(join(power, name), { recursive: true }); for (const [file, text] of Object.entries(files)) writeFileSync(join(power, name, file), `${text}\n`); };
const plug = (plugged, level) => { supply("AC", { type: "Mains", online: plugged ? 1 : 0 }); supply("BAT0", { type: "Battery", capacity: level, status: plugged ? "Charging" : "Discharging" }); };
plug(true, 80);

const config = join(trial, "config.json");
writeFileSync(config, JSON.stringify({
  wakeWord: "Hey Morgan", wakeEngine: "transcribe", engine: "piper", hotkey: null, echoCancel: true, record: "fake-mic {target}", followUpSeconds: 0, folders: [], sight: [],
  ollama: { url: "http://127.0.0.1:9", model: "fake", keepAlive: "1m" }, router: false,
}));
writeFileSync(join(trial, "key"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HEYMORGAN_SOCKET: socket, HEYMORGAN_ROLE: "local", HEYMORGAN_CLIENT_FILE: join(trial, "client.json"), HEYMORGAN_POWER: power,
  HEYMORGAN_CONFIG: config, HEYMORGAN_MEMORY: join(trial, "memory"), HEYMORGAN_KEY_FILE: join(trial, "key") };
const command = (line) => new Promise((resolve, reject) => {
  const client = connect(socket);
  let answer = "";
  client.on("connect", () => client.write(`${line}\n`));
  client.on("data", (chunk) => { answer += chunk; });
  client.on("error", reject);
  client.on("end", () => { try { resolve(JSON.parse(answer)); } catch { resolve({ raw: answer }); } });
});
const listen = (args) => command(`admin ${JSON.stringify({ op: "client.listen", args })}`);

let daemon;
let log = "";
async function start() {
  rmSync(socket, { force: true });
  daemon = spawn(process.execPath, ["daemon.mjs"], { cwd: root, env, stdio: ["ignore", "ignore", "pipe"] });
  daemon.stderr.on("data", (text) => { log += text; });
  for (let i = 0; i < 80 && !existsSync(socket); i++) await sleep(100);
  await sleep(1900);
}
const stop = () => new Promise((resolve) => { daemon.on("exit", resolve); daemon.kill("SIGTERM"); });
/** What the daemon has running, of the two: "both", "mic", "canceller" or "none". */
function running() {
  const kids = readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).map((pid) => {
    try { return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")[1] === String(daemon.pid) ? readFileSync(`/proc/${pid}/cmdline`, "utf8") : ""; } catch { return ""; }
  });
  const mic = kids.some((line) => /sleep\0001000|fake-mic/.test(line)), canceller = kids.some((line) => /^cat\0/.test(line) || /pw-cli/.test(line));
  return mic && canceller ? "both" : mic ? "mic" : canceller ? "canceller" : "none";
}

try {
  await start();
  check("started, it listens", running() === "both" && (await command("status")).muted === false, running());
  const off = await command("mute on");
  await sleep(200);
  check("stopped, its microphone and canceller are gone", off.muted && off.why === "off" && running() === "none", `${JSON.stringify(off)} ${running()}`);
  await command("toggle");
  await sleep(200);
  check("asked by its key, the microphone opens for that turn", running() === "mic", running());
  await command("toggle");
  await sleep(200);
  check("and is shut after, still not listening", running() === "none" && (await command("status")).muted === true, running());
  await stop();
  await start();
  check("still stopped after a restart", running() === "none" && (await command("status")).why === "off", running());
  const on = await command("mute off");
  await sleep(1900);
  check("started again, both are back", !on.muted && running() === "both", running());

  check("held", (await command("mute on hold")).why === "held");
  check("let go", (await command("mute off hold")).muted === false);
  await command("mute on");
  await command("mute on hold");
  check("a hold let go leaves the user's own stop", (await command("mute off hold")).why === "off");
  await command("mute off");
  await command("mute on hold");
  await stop();
  await start();
  check("a hold does not outlast a restart", (await command("status")).muted === false);

  plug(false, 30);
  check("on battery above the level, it listens", (await listen({ below: 20 })).listening.on === true);
  plug(false, 20);
  const low = (await listen({ below: 20 })).listening;
  check("at the level it stops", low.on === false && low.why === "battery" && low.battery === true, JSON.stringify(low));
  check("started by hand, it listens all the same", (await command("mute off")).muted === false);
  plug(true, 21);
  check("plugged in, it listens", (await listen({ below: 20 })).listening.on === true);
  plug(false, 90);
  check("only when plugged in: unplugged, it stops", (await listen({ plugged: true })).listening.why === "battery");
  await stop();
  await start();
  const kept = (await command(`admin {"op":"client.get"}`)).listening;
  check("both settings are kept", kept.below === 20 && kept.plugged === true && kept.on === false && running() === "none", JSON.stringify(kept));
  plug(true, 90);
  await sleep(16_500);
  check("plugged in, it starts by itself", (await command("status")).muted === false && running() !== "none", running());
} catch (error) {
  check("the trial ran", false, `${error.stack}\n${log.slice(-1500)}`);
}
await stop();
rmSync(trial, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
