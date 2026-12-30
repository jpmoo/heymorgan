// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// What the daemon, the command and the settings menu all need to agree on.

import { CLIENT_FILE, CONFIG_HOME, HOUSED, ROLE, ROOT, SHARE, TRIAL } from "./env.mjs"; // first: it settles where things are kept

import { spawn, spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir, hostname, networkInterfaces } from "node:os";
import { createAccess } from "./access.mjs";

export { CONFIG_HOME };
export const CONFIG = process.env.HEYMORGAN_CONFIG ?? join(CONFIG_HOME, "config.json");
export const SPEECH = SHARE;
export const VOICES = join(SPEECH, "voices");
export const PIPER = join(SPEECH, "piper", "piper");
export const MEMORY = process.env.HEYMORGAN_MEMORY ?? join(SPEECH, "memory");
export const VOICE_REPO = "https://huggingface.co/rhasspy/piper-voices/resolve/main";

// The settings a person is expected to change, and what they start as.
export const BASICS = {
  name: "Morgan",
  // What the assistant calls you, in speech and in its notes. null: "the user".
  userName: null,
  // How the assistant talks, in your own words; it goes into its instructions.
  style: "Talk the way a friend would: relaxed and warm, with contractions like I'd, you're and it's, everyday words, and nothing stiff or formal.",
  ollama: { url: "http://localhost:11434", model: "qwen3.6:35b-a3b" },
  oracleModel: "sonnet",
  // Kokoro sounds more natural; Piper is lighter and starts speaking sooner.
  engine: "kokoro",
  kokoroVoice: "af_heart",
  voice: "en_US-lessac-medium",
  wakeWord: "Hey Morgan",
  followUpSeconds: 6,
  // Finds earlier conversations by meaning. Changing it re-reads the whole transcript.
  embedModel: "nomic-embed-text",
  // Opens the chat window, as Hyprland writes a key: modifiers, then the key.
  hotkey: "SUPER, grave",
  // What the assistant may look at when asked: screen, clipboard, camera.
  sight: ["screen", "clipboard", "camera"],
};

// The topics memory starts out with. A model files a note far more reliably
// into a topic that exists than it invents a sensible set of its own: left to
// itself it made either one topic per fact or one topic for everything.
// {name} is the user's, where known.
export const STARTER_TOPICS = [
  ["About {name}", "Name, appearance, background: the basics."],
  ["People", "Family, friends and colleagues, and who each of them is."],
  ["Work", "The job, matters at work, meetings, and what colleagues do."],
  ["Projects", "Things being built or planned."],
  ["Home and routines", "The household, pets, and the pattern of the day and week."],
  ["Food and cooking", "Recipes liked, tastes, and techniques."],
  ["Creative outlets and hobbies", "What is made, played, practised or collected for its own sake."],
  ["Preferences", "How things should be done, and how to be spoken to and helped."],
  ["Tech setup", "Devices, software, and how they are set up."],
];

export function loadConfig() {
  return existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : {};
}

export function saveConfig(config) {
  mkdirSync(dirname(CONFIG), { recursive: true });
  writeFileSync(CONFIG, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
}

// The Oracle's long-lived token (`heymorgan login --token`, from `claude setup-token`): on a brain no one sits at,
// a login that lasts about a year rather than one kept alive by refreshing — which can fail ("OAuth session expired
// and could not be refreshed") and leave the Oracle silent until someone logs it in again.
export const ORACLE_TOKEN = join(CONFIG_HOME, "anthropic", "oauth-token");
export function oracleToken() {
  try { return readFileSync(ORACLE_TOKEN, "utf8").trim() || null; } catch { return null; }
}

// The Oracle's Claude login lives in its own directories, apart from any
// other Claude login on this machine — or is its own long-lived token.
export function oracleEnv({ token = true } = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(CLAUDE|ANTHROPIC)/.test(key)) env[key] = value;
  }
  env.ANTHROPIC_CONFIG_DIR = join(CONFIG_HOME, "anthropic");
  env.CLAUDE_CONFIG_DIR = join(CONFIG_HOME, "claude");
  const kept = token && oracleToken();
  if (kept) env.CLAUDE_CODE_OAUTH_TOKEN = kept;
  return env;
}

export const KOKORO = join(SPEECH, "kokoro-multi-lang-v1_0");
// In the model's own order: a voice's place in this list is its number.
export const KOKORO_VOICES = ("af_alloy,af_aoede,af_bella,af_heart,af_jessica,af_kore,af_nicole,af_nova,af_river,af_sarah,af_sky,"
  + "am_adam,am_echo,am_eric,am_fenrir,am_liam,am_michael,am_onyx,am_puck,am_santa,bf_alice,bf_emma,bf_isabella,bf_lily,"
  + "bm_daniel,bm_fable,bm_george,bm_lewis").split(",");

export const voiceFile = (name) => join(VOICES, `${name}.onnx`);

export function voiceRate(name) {
  try { return JSON.parse(readFileSync(`${voiceFile(name)}.json`, "utf8")).audio.sample_rate; } catch { return 22050; }
}

// Fetch a Piper voice by name (en_US-amy-medium lives at en/en_US/amy/medium/).
// Returns an error message, or null when the voice is in place.
export function fetchVoice(name) {
  const parts = name.match(/^(([a-z]+)_[A-Z]+)-(.+)-(x_low|low|medium|high)$/);
  if (!parts) return `${name} does not look like a Piper voice name (for example en_US-amy-medium)`;
  mkdirSync(VOICES, { recursive: true });
  const base = `${VOICE_REPO}/${parts[2]}/${parts[1]}/${parts[3]}/${parts[4]}/${name}.onnx`;
  for (const suffix of ["", ".json"]) {
    const file = voiceFile(name) + suffix;
    if (existsSync(file)) continue;
    console.log(`fetching ${name}.onnx${suffix}`);
    if (spawnSync("curl", ["-fL", "--progress-bar", "-o", file, base + suffix], { stdio: "inherit" }).status !== 0) {
      rmSync(file, { force: true });
      return `could not fetch ${name}; check the name against the samples page`;
    }
  }
  return null;
}

// Speak a line in a voice, here and now, without involving the daemon.
export function previewVoice(name, text) {
  const command = `'${PIPER}' --model '${voiceFile(name)}' --output-raw 2>/dev/null`
    + ` | pw-play --raw --rate ${voiceRate(name)} --channels 1 --format s16 -`;
  spawnSync("sh", ["-c", command], { input: text + "\n", stdio: ["pipe", "ignore", "ignore"] });
}

// What is read aloud to teach Morgan a voice: on screen in the settings, or
// said by Morgan, line by line, on a device with no screen.
export function enrolPhrases(config) {
  const name = config.name ?? BASICS.name;
  const wake = ("wakeWord" in config ? config.wakeWord : null) ?? `Hey ${name}`;
  return [
    `${wake}, what's on my calendar for tomorrow afternoon?`,
    "Remind me to pick up the dry cleaning on the way home.",
    "The quick brown fox jumps over the lazy dog by the river.",
    `${wake}, read me the first three things on my task list.`,
    "I'd like to hear the weather for the weekend, please.",
    `${name}, stop. Never mind, that's all for now, thanks.`,
  ];
}

// Memory and transcripts are encrypted at rest with a key held in the login
// keyring. Each sealed piece is base64 of nonce, tag and AES-256-GCM ciphertext.
let key = null;

// Whether anything is sealed already, so that a new key would lock it away.
function sealedAlready() {
  return [MEMORY, join(SPEECH, "history")].some((dir) => existsSync(dir)
    && readdirSync(dir, { recursive: true }).some((name) => /\.(sealed|topic|picture|document|voice)$/.test(String(name))));
}

export function dataKey() {
  if (key) return key;
  // On the server, a file only its account can read, put there by `heymorgan key import`.
  const file = process.env.HEYMORGAN_KEY_FILE;
  if (file) {
    // A headless device's first start: nothing sealed yet, so a key of its own is made.
    if (!existsSync(file) && ROLE !== "server" && !sealedAlready()) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
    }
    if (!existsSync(file)) throw new Error(`there is no memory key at ${file}: put one there with \`heymorgan key import\``);
    key = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
    if (key.length !== 32) throw new Error(`the memory key in ${file} is not the right size`);
    return key;
  }
  const script = join(dirname(fileURLToPath(import.meta.url)), "keyring.py");
  // A new key is made only for a memory that has nothing sealed in it yet. With
  // sealed memory already there, a missing key means the keyring lost it, and a
  // new one would lock that memory away for good (as happened at a boot).
  const sealed = sealedAlready();
  const result = spawnSync("python3", [script, ...(sealed ? ["--no-create"] : [])], { encoding: "utf8" });
  // A keyring that is locked or not yet up says so; one that answers with nothing has lost the key.
  if (result.status !== 0 && sealed && !result.stderr.trim()) {
    throw new Error("the login keyring has no memory key, but there is memory sealed with one: put that key back with "
      + "`heymorgan key import` (`heymorgan key export` on the server shows it)");
  }
  if (result.status !== 0) throw new Error(`the login keyring did not give up the data key: ${result.stderr.trim().split("\n").pop()}`);
  key = Buffer.from(result.stdout.trim(), "base64");
  if (key.length !== 32) throw new Error("the data key in the login keyring is not the right size");
  return key;
}

export function seal(text) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dataKey(), nonce);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
}

export function unseal(sealed) {
  const raw = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", dataKey(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

export const readSealed = (file) => unseal(readFileSync(file, "utf8").trim());
export const writeSealed = (file, text) => writeFileSync(file, seal(text) + "\n", { mode: 0o600 });

export const readOnly = (tool) => Boolean(tool.annotations?.readOnlyHint);

// What Morgan does with a tool (protocol 1.5): "allow" runs it when the model
// calls it, "ask" puts it to the user for a yes first, "off" keeps it from the
// model. A tool's own setting wins — "allow", "ask" or "off", or the older true
// and false — and otherwise: a tool that reads is allowed, one that changes
// something asks if the server's blanket setting is "all" and is off if not.
export const TOOL_MODES = ["allow", "ask", "off"];
export function toolMode(spec, tool) {
  const set = spec.tools?.[tool.name];
  if (TOOL_MODES.includes(set)) return set;
  if (set === false) return "off";
  if (set === true) return readOnly(tool) ? "allow" : "ask";
  return readOnly(tool) ? "allow" : spec.allow === "all" ? "ask" : "off";
}
export const toolAllowed = (spec, tool) => toolMode(spec, tool) !== "off";

// The service, under its old name where it has not been switched over yet.
// A brain kept in its checkout is a system service, as the other apps on the
// home server are; a brain in someone's session is heymorgan-brain, beside
// that machine's device (heymorgan).
export function serviceName() {
  if (ROLE === "server" && !HOUSED) return "heymorgan-brain.service";
  const scope = HOUSED ? [] : ["--user"];
  return spawnSync("systemctl", [...scope, "cat", "heymorgan.service"], { stdio: "ignore" }).status === 0 ? "heymorgan.service" : "heyclaude.service";
}

export function restartDaemon() {
  if (TRIAL) return; // a trial configuration, not the service's
  if (HOUSED) spawnSync("sudo", ["systemctl", "restart", serviceName()], { stdio: "inherit" });
  else spawnSync("systemctl", ["--user", "restart", serviceName()]);
}

// ---------------------------------------------------------------- where the brain is
//
// A device reaches its brain at an address, with a key, whether the brain is
// the home server or this same laptop. `heymorgan serve` makes this machine a
// brain as well as a device: the brain as its own service (heymorgan-brain),
// a key for this machine's device, and the device pointed at localhost.

export const BRAIN_PORT = 8790;
const BRAIN_UNIT = join(homedir(), ".config", "systemd", "user", "heymorgan-brain.service");
// The brain's keys, where a brain in this account's session keeps them (env.mjs: not HOUSED).
const SESSION_ACCESS = join(CONFIG_HOME, "access.json");

// Whether an address is this machine.
export function isHere(address) {
  const host = String(address ?? "").replace(/^\w+:\/\//, "").replace(/[/:].*$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return ["localhost", "127.0.0.1", "::1", hostname().toLowerCase()].includes(host);
}

export const brainInstalled = () => existsSync(BRAIN_UNIT);

const readClientFile = () => { try { return JSON.parse(readFileSync(CLIENT_FILE, "utf8")); } catch { return {}; } };
function writeClientFile(value) {
  mkdirSync(dirname(CLIENT_FILE), { recursive: true });
  writeFileSync(CLIENT_FILE, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}

// This machine as a brain, and its device a client of it. Its memory, models
// and Claude sign-in are this account's own (as a whole Morgan's were).
// Returns what the device was pointed at; the device itself is started again
// by whoever asked.
export function serveHere({ device, port = BRAIN_PORT } = {}) {
  if (TRIAL) throw new Error("not in a trial");
  const kept = readClientFile();
  device = String(device || kept.device || hostname()).trim();
  const unit = readFileSync(join(ROOT, "systemd", "heymorgan-brain.service"), "utf8")
    .replaceAll("@NODE@", process.execPath).replaceAll("@CHECKOUT@", ROOT).replaceAll("@PORT@", String(port));
  mkdirSync(dirname(BRAIN_UNIT), { recursive: true });
  writeFileSync(BRAIN_UNIT, unit);
  // A key for this machine's device, made before the brain starts and reads its list.
  const access = createAccess(SESSION_ACCESS);
  access.remove(device);
  const key = access.add(device);
  const systemctl = (...args) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
  systemctl("daemon-reload");
  systemctl("enable", "heymorgan-brain.service");
  const started = systemctl("restart", "heymorgan-brain.service");
  if (started.status !== 0) throw new Error(`the brain did not start: ${started.stderr.trim()}`);
  const server = `localhost:${port}`;
  writeClientFile({ ...kept, server, key, device });
  return { server, device };
}

// This machine's brain stopped and left off at login, when its device goes to another.
export function stopServingHere() {
  if (TRIAL || !brainInstalled()) return false;
  spawnSync("systemctl", ["--user", "disable", "--now", "heymorgan-brain.service"], { stdio: "ignore" });
  return true;
}

/*
 * Whether the other end of a connection is still there. A machine that slept
 * and woke on another network holds a socket that looks open and says nothing
 * otherwise for a quarter of an hour (2026-12-26). Asked only when there is a
 * reason to (the network changed, something is about to be sent), never on a
 * clock: one WebSocket ping, which every client answers by itself, and no
 * answer in time drops the connection, for `close` to see to. Asked before
 * something is sent, not after, as the answer would wait behind it; and bytes
 * coming in, or an earlier thing still going out, are answer enough.
 */
const asking = new WeakSet();
export function stillThere(link, within = 8000) {
  if (link.readyState !== 1 || asking.has(link)) return;
  asking.add(link);
  const read = link._socket?.bytesRead, left = link.bufferedAmount;
  link.ping();
  setTimeout(() => {
    asking.delete(link);
    if (link.readyState === 1 && link._socket?.bytesRead === read && link.bufferedAmount >= left) link.terminate();
  }, within).unref?.();
}

/** This machine's network addresses. */
export const addresses = () => new Set(Object.values(networkInterfaces()).flat().map((entry) => entry.address));

/*
 * Told when this machine's addresses change (another network, or back from
 * sleep): the system says so through `ip monitor`, which sits silent until
 * then. It also speaks when an address is only renewed, which is let pass.
 * Without `ip`, never told: what is sent is still asked after.
 */
export function onNetworkChange(then, { settle = 2000, command = ["ip", "monitor", "address"], now = addresses } = {}) {
  const said = () => [...now()].sort().join(" ");
  let was = said(), timer = null, moved = false;
  const watcher = spawn(command[0], command.slice(1), { stdio: ["ignore", "pipe", "ignore"] });
  watcher.on("error", () => {});
  watcher.stdout.on("data", () => {
    // Gone and back again before it settles is a change too: the sleep between.
    const is = said();
    if (is !== was) { was = is; moved = true; }
    if (!moved) return;
    clearTimeout(timer);
    timer = setTimeout(() => { moved = false; was = said(); then(); }, settle);
  });
  process.on("exit", () => watcher.kill());
  return watcher;
}

/**
 * What a model wrote, up to where it began to go round: a sentence said already ends it. One stopped at its limit
 * (`cut`) ends at its last whole sentence; "" if it had none.
 */
export function unlooped(text, cut = false) {
  const whole = String(text ?? "").trim();
  if (!cut) return whole;
  const seen = new Set(), out = [];
  for (const [sentence] of whole.matchAll(/[^.!?\n]+(?:[.!?]+["'\u201d\u2019)]*(?=\s|$)|\n+)/g)) {
    const plain = sentence.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!plain) continue;
    if (seen.has(plain)) break;
    seen.add(plain);
    out.push(sentence.trim());
  }
  return out.join(" ");
}
