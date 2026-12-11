import {api} from "./saves.js?v=10";
import {startGame} from "./player.js?v=10";
import {$, read, write} from "./ui.js?v=10";

const playId = new URL(location.href).searchParams.get("game");
const favorites = read("favorites", []);
const recents = read("recent", {});
let catalog;

if (isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(error => console.warn(error));
}

function renderLibrary() {
  const query = $("search").value.trim().normalize("NFKC").toLocaleLowerCase();
  const system = $("system").value;
  const view = $("view").value;
  const games = catalog.games.filter(game =>
    (!system || system === game.system) &&
    (view !== "favorite" || favorites.includes(game.id)) &&
    (view !== "recent" || recents[game.id]) &&
    [game.title, game.filename, game.code].some(text =>
      text.normalize("NFKC").toLocaleLowerCase().includes(query)));
  if (view === "recent") games.sort((a, b) => recents[b.id] - recents[a.id]);
  $("library-status").textContent = games.length ? games.length + " 本" :
    (catalog.games.length ? "条件に一致するゲームがありません" : "「ROMを追加」から .gba、.gbc、.gb を選べます");
  $("games").replaceChildren(...games.map(game => gameRow(game, view)));
}

function gameRow(game, view) {
  const row = document.createElement("li");
  const link = document.createElement("a");
  link.className = "game-link";
  link.href = "/play?game=" + game.id;
  const tag = document.createElement("span");
  tag.className = "game-tag";
  tag.textContent = game.system.toUpperCase();
  const info = document.createElement("span");
  info.className = "game-info";
  const name = document.createElement("b");
  name.textContent = game.title;
  const filename = document.createElement("small");
  filename.textContent = game.filename;
  info.append(name, filename);
  link.append(tag, info);
  const favorite = document.createElement("button");
  favorite.setAttribute("aria-label", game.title + "のお気に入り");
  const mark = () => {
    const selected = favorites.includes(game.id);
    favorite.textContent = selected ? "★" : "☆";
    favorite.setAttribute("aria-pressed", selected);
  };
  mark();
  favorite.onclick = () => {
    const index = favorites.indexOf(game.id);
    if (index < 0) favorites.push(game.id);
    else favorites.splice(index, 1);
    write("favorites", favorites);
    if (view === "favorite") renderLibrary();
    else mark();
  };
  row.append(link, favorite);
  return row;
}

async function refresh(background = false) {
  try {
    const next = await api("/api/library").then(response => response.json());
    if (!background || JSON.stringify(next) !== JSON.stringify(catalog)) {
      catalog = next;
      renderLibrary();
    }
  } catch (error) {
    if (!background || !catalog) $("library-status").textContent = error.message;
  }
}

async function uploadROMs(event) {
  const picker = event.currentTarget;
  const files = Array.from(picker.files);
  picker.value = "";
  if (!files.length) return;
  const status = $("rom-upload-status");
  status.hidden = false;
  picker.disabled = true;
  let added = 0;
  let duplicates = 0;
  const errors = [];
  try {
    for (const file of files) {
      status.dataset.kind = "";
      status.textContent = "Macに保存中（" + (added + duplicates + errors.length + 1) + "/" + files.length + "） " + file.name;
      try {
        if (file.size > 32 * 1024 * 1024) throw new Error("ROMは1本あたり32 MiBまでです");
        const result = await api("/api/roms", {
          method: "POST", timeout: 300000,
          headers: {"X-Retro-Filename": encodeURIComponent(file.name), "Content-Type": "application/octet-stream"},
          body: file
        }).then(response => response.json());
        if (result.added) added++;
        else duplicates++;
      } catch (error) {
        errors.push(file.name + "（" + error.message + "）");
      }
    }
    if (added) {
      $("view").value = "";
      $("system").value = "";
      $("search").value = "";
    }
    await refresh();
    const result = ["追加 " + added + " 本"];
    if (duplicates) result.push("登録済み " + duplicates + " 本");
    if (errors.length) result.push("失敗 " + errors.length + " 本: " + errors.join("、"));
    status.dataset.kind = errors.length ? "warn" : "saved";
    status.textContent = result.join(" · ");
  } finally {
    picker.disabled = false;
  }
}

async function play() {
  $("library").hidden = true;
  $("play").hidden = false;
  document.body.classList.add("playing");
  $("back").onclick = () => location.assign("/");
  $("settings").onclick = () => $("panel").showModal();
  const status = (message, kind = "") => {
    $("status").textContent = message;
    $("status").dataset.kind = kind;
  };
  try {
    catalog = await api("/api/library").then(response => response.json());
    const game = catalog.games.find(item => item.id === playId);
    if (!game) throw new Error("ROMが見つかりません");
    await startGame(game, catalog.version, status);
  } catch (error) {
    status(error.message, "warn");
  }
}

if (playId) {
  void play();
} else {
  for (const id of ["search", "system", "view"]) {
    $(id).oninput = () => { if (catalog) renderLibrary(); };
  }
  $("refresh").onclick = () => refresh();
  $("rom-files").onchange = uploadROMs;
  void refresh();
  setInterval(() => { if (!document.hidden) refresh(true); }, 12000);
}
