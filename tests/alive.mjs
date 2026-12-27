// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Jeff Moore
// A connection cut without a word (a machine that slept and woke on another
// network) is dropped by whichever end asks after it; one that is only slow is
// kept, and nothing is sent that nobody asked for. No Morgan needed:
//   node tests/alive.mjs
import { connect, createServer } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { onNetworkChange, stillThere } from "../lib.mjs";

let failures = 0;
const check = (what, ok, seen) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${JSON.stringify(seen)}`}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WITHIN = 300;

const listener = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((resolve) => listener.on("listening", resolve));
// Between the two, a wire that can be cut without either end being told, or made slow.
const wires = [];
const between = createServer((a) => {
  const b = connect(listener.address().port, "127.0.0.1");
  const wire = { cut() { a.unpipe(b); b.unpipe(a); a.pause(); b.pause(); }, a, b };
  a.pipe(b); b.pipe(a);
  for (const end of [a, b]) end.on("error", () => {});
  wires.push(wire);
});
await new Promise((resolve) => between.listen(0, "127.0.0.1", resolve));

async function pair() {
  const served = new Promise((resolve) => listener.once("connection", resolve));
  const device = new WebSocket(`ws://127.0.0.1:${between.address().port}`);
  await new Promise((resolve) => device.on("open", resolve));
  const brain = await served;
  const gone = { device: false, brain: false };
  device.on("close", () => { gone.device = true; });
  brain.on("close", () => { gone.brain = true; });
  for (const link of [device, brain]) link.on("error", () => {});
  return { device, brain, gone, wire: wires.at(-1) };
}

const quiet = await pair();
const sentBefore = quiet.wire.a.bytesRead + quiet.wire.b.bytesRead;
await sleep(WITHIN * 3);
check("nothing is sent while nobody asks", quiet.wire.a.bytesRead + quiet.wire.b.bytesRead === sentBefore);
stillThere(quiet.device, WITHIN); stillThere(quiet.brain, WITHIN);
await sleep(WITHIN * 2);
check("one that answers is kept", !quiet.gone.device && !quiet.gone.brain, quiet.gone);
quiet.wire.cut();
await sleep(WITHIN);
check("a cut one looks open until asked after", !quiet.gone.device && !quiet.gone.brain, quiet.gone);
stillThere(quiet.device, WITHIN); stillThere(quiet.brain, WITHIN);
await sleep(WITHIN * 2);
check("asked, the device drops it", quiet.gone.device, quiet.gone);
check("and so does the brain", quiet.gone.brain, quiet.gone);

// Something large going out slowly: asked after meanwhile, by both ends, it is still alive.
const slow = await pair();
slow.wire.a.unpipe(slow.wire.b);
let arrived = 0;
slow.brain.on("message", (data) => { arrived = data.length; });
slow.wire.a.on("data", (chunk) => { slow.wire.a.pause(); setTimeout(() => { slow.wire.b.write(chunk); slow.wire.a.resume(); }, 5); });
slow.wire.a.resume();
stillThere(slow.device, WITHIN);
slow.device.send(Buffer.alloc(16 * 1024 * 1024));
let took = 0;
for (; took < 100 && !arrived && !slow.gone.device; took++) { stillThere(slow.device, WITHIN); stillThere(slow.brain, WITHIN); await sleep(100); }
check(`a large thing sent slowly gets there (${took / 10} s)`, arrived === 16 * 1024 * 1024 && took > 6 && !slow.gone.device && !slow.gone.brain, { arrived, took, ...slow.gone });

// The network: a renewal says nothing; another address, or the same one gone and back, says so once.
let has = "192.168.0.2", told = 0;
const watcher = onNetworkChange(() => told++, { settle: 150, command: ["cat", "/dev/stdin"], now: () => new Set([has]) });
const line = () => watcher.stdout.emit("data", Buffer.from("x"));
line(); await sleep(250);
check("an address only renewed is no change", told === 0, told);
has = "192.168.1.9"; line(); line(); await sleep(250);
check("another network is told, once", told === 1, told);
has = ""; line(); has = "192.168.1.9"; line(); await sleep(250);
check("asleep and back on the same one is told too", told === 2, told);
watcher.kill();

console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
