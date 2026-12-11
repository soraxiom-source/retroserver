import {api, bytes} from "./saves.js?v=10";

export const $ = id => document.getElementById(id);
export const formatDate = date => new Date(date).toLocaleString("ja-JP");
export const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem("retro:" + key)) ?? fallback; }
  catch { return fallback; }
};
export const write = (key, value) => {
  try { localStorage.setItem("retro:" + key, JSON.stringify(value)); }
  catch { /* Preferences may be unavailable in private browsing. */ }
};

export function download(name, data) {
  const url = URL.createObjectURL(new Blob([bytes(data)], {type: "application/octet-stream"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function layoutControls() {
  const layout = $("touch-controls");
  function update() {
    layout.classList.toggle("swap", $("hand").value === "swap");
    layout.style.setProperty("--pad-scale", $("scale").value);
    layout.style.setProperty("--pad-opacity", $("opacity").value);
    layout.style.setProperty("--pad-inset", $("inset").value + "%");
    layout.style.setProperty("--pad-y", $("offset").value + "px");
  }
  for (const key of ["hand", "scale", "opacity", "inset", "offset"]) {
    $(key).value = read("pad:" + key, $(key).value);
    $(key).oninput = () => {
      write("pad:" + key, $(key).value);
      update();
    };
  }
  update();
  const consoleArea = layout.closest(".console");
  for (const event of ["gesturestart", "gesturechange", "dblclick", "contextmenu"]) {
    consoleArea.addEventListener(event, e => e.preventDefault(), {passive: false});
  }
  const player = $("play");
  const expand = $("expand");
  const normalView = $("normal-view");
  function setExpanded(value) {
    player.classList.toggle("expanded", value);
    expand.setAttribute("aria-pressed", value);
    expand.textContent = value ? "縮小" : "拡大";
    normalView.hidden = !value;
    window.dispatchEvent(new Event("resize"));
  }
  expand.onclick = () => setExpanded(!player.classList.contains("expanded"));
  normalView.onclick = () => setExpanded(false);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !$("panel").open && player.classList.contains("expanded")) {
      setExpanded(false);
    }
  });
}

export async function offlineControls(game, version) {
  const pin = $("pin");
  const message = $("offline-status");
  if (!isSecureContext || !("serviceWorker" in navigator) || !("caches" in window)) {
    pin.disabled = true;
    message.textContent = "キャッシュには信頼されたHTTPS接続が必要です";
    return false;
  }
  let cache;
  try {
    cache = await caches.open("retroserver-offline-" + version);
  } catch (error) {
    message.textContent = error.message;
    pin.disabled = true;
    return false;
  }
  const cached = Boolean(await cache.match(game.url));
  const update = pinned => {
    pin.textContent = pinned ? "端末からROMキャッシュを削除" : "このゲームを端末に保存";
    message.textContent = pinned ? "この端末でオフライン起動できます" : "";
  };
  update(cached);
  pin.onclick = async () => {
    pin.disabled = true;
    try {
      if (await cache.match(game.url)) {
        await cache.delete(game.url);
        update(false);
        return;
      }
      message.textContent = "ROMとコアを保存中…";
      await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Service Workerを準備できません")), 8000))]);
      const files = await api("/api/emulator-files?core=" + game.core).then(response => response.json());
      if (!files.length) throw new Error("エミュレータのファイルが見つかりません");
      await cache.addAll(files);
      await cache.add(game.url);
      update(true);
    } catch (error) {
      message.textContent = error.message;
    } finally {
      pin.disabled = false;
    }
  };
  return cached;
}

export async function renderStates(game, version, session, emulator, tick) {
  const list = $("states");
  let records = [];
  try {
    records = await api(session.path + "/states").then(response => response.json());
    $("state-status").textContent = "";
  } catch (error) {
    $("state-status").textContent = error.message;
  }
  list.replaceChildren(...Array.from({length: 5}, (_, index) => {
    const slot = index + 1;
    const record = records.find(item => item.slot === slot);
    const row = document.createElement("li");
    const title = document.createElement("span");
    title.textContent = slot + " · " + (record ?
      formatDate(record.updated) + " · " + record.core + " " + record.version : "空き");
    const save = document.createElement("button");
    const load = document.createElement("button");
    save.textContent = "保存";
    load.textContent = "読込";
    load.disabled = !record?.compatible;
    for (const button of [save, load]) button.onclick = async () => {
      if (button === save && record && !confirm("このスロットを上書きしますか？")) return;
      save.disabled = load.disabled = true;
      try {
        if (!await tick(true)) throw new Error("Macに再接続してから操作してください");
        const headers = session.headers({"X-Retro-Core": game.core, "X-Retro-Version": version});
        const path = session.path + "/states/" + slot;
        if (button === save) {
          await api(path, {method: "PUT", headers, body: emulator.gameManager.getState()});
          await renderStates(game, version, session, emulator, tick);
        } else {
          const data = await api(path, {headers}).then(response => response.arrayBuffer());
          emulator.gameManager.loadState(new Uint8Array(data));
          $("panel").close();
        }
      } catch (error) {
        $("state-status").textContent = error.message;
      } finally {
        save.disabled = false;
        load.disabled = !record?.compatible;
      }
    };
    row.append(title, save, load);
    return row;
  }));
}
