import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";

const {webkit} = await import(process.env.PLAYWRIGHT_PACKAGE ?
  pathToFileURL(process.env.PLAYWRIGHT_PACKAGE).href : "playwright");
const origin = process.argv[2] || "http://127.0.0.1:18768";
const {games} = await fetch(origin + "/api/library").then(response => response.json());
const gba = games.find(game => game.code === "ZZRS");
assert.ok(gba, "Use the isolated GBA fixture server");
const browser = await webkit.launch();
try {
  const readMac = async () => {
    const response = await fetch(origin + "/api/games/" + gba.id + "/save");
    return response.ok ? new Uint8Array(await response.arrayBuffer())[0] : 255;
  };
  const previous = await readMac();
  const target = ((previous === 255 ? 0 : previous) + 1) & 255;
  const errors = [];
  async function play(game) {
    const context = await browser.newContext({viewport: {width: 1024, height: 768}});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/play?game=" + game.id);
    await page.locator(".ejs_start_button").click();
    try {
      await page.waitForFunction(() => window.EJS_emulator?.started &&
        !document.querySelector("#sync").disabled && EJS_emulator.gameManager.getFrameNum() >= 3);
    } catch (error) {
      throw new Error(await page.locator("#status").textContent() + "\n" + errors.join("\n"), {cause: error});
    }
    return {context, page};
  }
  async function leave({page, context}) {
    await page.locator("#back").click();
    await page.waitForURL(origin + "/");
    await context.close();
  }
  const first = await play(gba);
  await first.page.locator("#emulator").focus();
  await first.page.keyboard.down("z");
  await first.page.waitForTimeout(350);
  await first.page.keyboard.up("z");
  await first.page.waitForFunction(async ({id, target}) => {
    const response = await fetch("/api/games/" + id + "/save");
    return response.ok && new Uint8Array(await response.arrayBuffer())[0] === target;
  }, {id: gba.id, target}, {polling: 500});
  await leave(first);
  const next = await play(gba);
  assert.equal(await next.page.evaluate(() => EJS_emulator.gameManager.getSaveFile()[0]), target);
  const save = await fetch(origin + "/api/games/" + gba.id + "/save");
  const imported = Buffer.from(await save.arrayBuffer());
  imported[0] = (target + 7) & 255;
  await next.page.locator("#settings").click();
  next.page.once("dialog", dialog => dialog.accept());
  await next.page.locator("#import").setInputFiles({
    name: "fixture.sav", mimeType: "application/octet-stream", buffer: imported
  });
  await next.page.waitForFunction(expected => EJS_emulator.gameManager.getSaveFile()?.[0] === expected,
    imported[0], {polling: 300});
  assert.equal(await readMac(), imported[0]);
  console.log("WebKit .sav import and export verified");
  await leave(next);
  console.log("WebKit GBA keyboard input, Mac SRAM upload, and reload verified");
  for (const game of games.filter(game => ["RETRO GB", "RETRO GBC"].includes(game.title))) {
    const run = await play(game);
    assert.equal(await run.page.evaluate(() => EJS_emulator.getCore()), "gambatte");
    await leave(run);
    console.log("WebKit " + game.system.toUpperCase() + " Gambatte core boot verified");
  }
} finally {
  await browser.close();
}
