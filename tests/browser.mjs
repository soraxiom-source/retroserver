import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";

const server = process.argv[2] || "http://127.0.0.1:18766";
const chrome = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const directory = await mkdtemp(join(tmpdir(), "retroserver-chrome-"));
const child = spawn(chrome, ["--headless=new", "--no-first-run", "--disable-background-networking",
  "--remote-debugging-port=0", "--use-gl=angle", "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader", "--user-data-dir=" + directory], {stdio: "ignore"});
let socket;
const events = [];

async function until(read, label, attempts = 100) {
  for (let i = 0; i < attempts; i++) {
    const result = await read();
    if (result) return result;
    await sleep(200);
  }
  throw new Error("Timed out: " + label + "\n" + events.slice(-18).join("\n"));
}

try {
  const address = await until(async () => {
    try {
      const [port, path] = (await readFile(join(directory, "DevToolsActivePort"), "utf8")).trim().split("\n");
      return "ws://127.0.0.1:" + port + path;
    } catch { return null; }
  }, "Chrome DevTools");
  socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once: true});
    socket.addEventListener("error", reject, {once: true});
  });
  let next = 0;
  const callbacks = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const [resolve, reject] = callbacks.get(message.id);
      callbacks.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown") {
      events.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      events.push(message.params.entry.text);
    } else if (message.method === "Page.javascriptDialogOpening") {
      void command("Page.handleJavaScriptDialog", {accept: true}, message.sessionId);
    }
  });

  function command(method, params = {}, sessionId) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      callbacks.set(id, [resolve, reject]);
      socket.send(JSON.stringify({id, method, params, sessionId}));
    });
  }

  async function tab(touch = false) {
    const {browserContextId} = await command("Target.createBrowserContext");
    const {targetId} = await command("Target.createTarget", {url: "about:blank", browserContextId});
    const {sessionId} = await command("Target.attachToTarget", {targetId, flatten: true});
    const send = (method, params) => command(method, params, sessionId);
    for (const domain of ["Page", "Runtime", "Log", "Network"]) await send(domain + ".enable");
    if (touch) {
      await send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
      await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
    }
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", {expression, returnByValue: true, userGesture: true});
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || expression);
      return result.result.value;
    };
    const click = async selector => {
      const point = await until(() => evaluate("(() => {const target = document.querySelector(" +
        JSON.stringify(selector) + "); target?.scrollIntoView({block:\"center\"}); const r = target?.getBoundingClientRect(); return r?.width && {x:r.x+r.width/2,y:r.y+r.height/2}})()"), selector);
      if (touch) {
        await send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [point]});
        await sleep(125);
        await send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
      } else {
        await send("Input.dispatchMouseEvent", {type: "mousePressed", ...point, button: "left", clickCount: 1});
        await send("Input.dispatchMouseEvent", {type: "mouseReleased", ...point, button: "left", clickCount: 1});
      }
    };
    return {send, evaluate, click, close: () => command("Target.disposeBrowserContext", {browserContextId})};
  }

  const listing = await fetch(server + "/api/library").then(response => response.json());
  const game = listing.games.find(game => game.code === "ZZRS");
  assert.ok(game, "Generate the test ROM in the isolated test server's ROM directory");
  const saveUrl = server + "/api/games/" + game.id + "/save";
  const readSave = async () => {
    const response = await fetch(saveUrl);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  };
  const previous = (await readSave())?.[0] ?? 0;
  const first = await tab(true);
  await first.send("Page.navigate", {url: server + "/"});
  await first.click(".game-link");
  await first.click(".ejs_start_button");
  await until(() => first.evaluate("window.EJS_emulator?.started && !document.querySelector('#sync').disabled"), "mGBA start");
  const sramByte = "window.EJS_emulator.gameManager.getSaveFile()?.[0]";
  await sleep(850);
  await first.click(".pad.a");
  let expected = ((previous === 255 ? 0 : previous) + 1) & 255;
  await until(async () => (await readSave())?.[0] === expected, "automatic save on the Mac");
  assert.equal(await first.evaluate(sramByte), expected);
  console.log("mGBA, touch A input, and automatic SRAM upload verified");
  await first.click("#settings");
  await first.click("#states li button:first-of-type");
  await until(() => first.evaluate("!document.querySelector('#states li button:last-of-type').disabled"), "state slot saved");
  await first.click("#states li button:last-of-type");
  await until(() => first.evaluate("!document.querySelector('#panel').open"), "state loaded");
  await first.click("#settings");
  await first.click("#pin");
  await until(() => first.evaluate("document.querySelector('#offline-status').textContent.includes('オフライン起動')"), "ROM and core cached");
  await first.click(".panel-head button");
  const network = offline => first.send("Network.emulateNetworkConditions", {
    offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1
  });
  await network(true);
  await first.click(".pad.a");
  await until(() => first.evaluate("!document.querySelector('#draft-export').hidden"), "save journaled offline");
  assert.equal((await readSave())[0], expected);
  expected = (expected + 1) & 255;
  await first.click("#back");
  await until(() => first.evaluate("location.pathname === '/'"), "offline library");
  await first.click(".game-link");
  await first.click(".ejs_start_button");
  await until(() => first.evaluate("window.EJS_emulator?.started && !document.querySelector('#sync').disabled"), "offline core boot");
  assert.equal(await first.evaluate(sramByte), expected);
  await network(false);
  await until(async () => (await readSave())?.[0] === expected, "save synced after reconnect", 290);
  console.log("Offline reload restored the local draft and synchronized after reconnect");
  await first.click("#back");
  await until(() => first.evaluate("location.pathname === '/'"), "session released");
  await first.close();

  const second = await tab();
  await second.send("Page.navigate", {url: server + "/play?game=" + game.id});
  await second.click(".ejs_start_button");
  await until(() => second.evaluate("window.EJS_emulator?.started && !document.querySelector('#sync').disabled"), "mGBA restart");
  assert.equal(await second.evaluate(sramByte), expected);
  console.log("Separate Chrome profile restored the Mac SRAM; state slot save/load verified");
  await second.click("#back");
  await until(() => second.evaluate("location.pathname === '/'"), "second session released");
  await second.close();
} finally {
  socket?.close();
  if (child.exitCode === null) child.kill();
  try { await rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 120}); }
  catch { /* Chrome may still be shutting down. */ }
}
