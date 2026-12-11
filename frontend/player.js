import {base64, bytes, SaveSession} from "./saves.js?v=10";
import {audioContext, bindAudioResume, bindTouch, boot, snapshot} from "./emulator.js?v=10";
import {$, download, formatDate, layoutControls, offlineControls, read, renderStates, write} from "./ui.js?v=10";

export async function startGame(game, version, status) {
  $("play").dataset.system = game.system;
  $("play").style.setProperty("--game-aspect", game.width + " / " + game.height);
  $("game-title").textContent = game.title;
  document.title = game.title + " · RetroServer";
  const launch = new URL(location.href);
  const silent = launch.searchParams.get("sound") === "off";
  let emulator, errorMessage, leaving = false;
  const session = new SaveSession(game, (message, kind) => {
    status(errorMessage || message, errorMessage ? "warn" : kind);
    $("last-sync").textContent = session.current?.updated ?
      "Macでの最終保存 " + formatDate(session.current.updated) : "Macに通常セーブがありません";
    if (session.current?.save) $("export").href = session.path + "/save";
    else $("export").removeAttribute("href");
    $("rtc-export").hidden = !session.current?.rtc;
    $("draft-export").hidden = !session.pending?.save;
    $("draft-rtc").hidden = !session.pending?.rtc;
    $("use-server").hidden = !session.conflict || session.replaced;
    $("recovered-save").hidden = !session.record.recovered?.save;
    $("recovered-rtc").hidden = !session.record.recovered?.rtc;
    if (session.replaced) {
      emulator?.pause();
      $("pause").disabled = true;
      $("reset").disabled = true;
      $("import").disabled = true;
    }
  });
  $("rtc-export").href = session.path + "/save?part=rtc";
  $("draft-export").onclick = () => download(game.id + "-unsynced.sav", session.pending.save);
  $("draft-rtc").onclick = () => download(game.id + "-unsynced.rtc", session.pending.rtc);
  $("recovered-save").onclick = () => download(game.id + "-before-takeover.sav", session.record.recovered.save);
  $("recovered-rtc").onclick = () => download(game.id + "-before-takeover.rtc", session.record.recovered.rtc);
  const offline = await offlineControls(game, version);
  try {
    await session.open(offline);
  } catch (error) {
    await session.release();
    if (error.code !== "lease-busy") throw error;
    status(error.message, "warn");
    const takeover = $("takeover");
    takeover.hidden = false;
    await new Promise(resolve => {
      takeover.onclick = async () => {
        if (!confirm("別のタブのプレイを終了し、Macに最後に保存された続きから始めますか？")) return;
        takeover.disabled = true;
        try {
          await session.open(false, true);
          takeover.hidden = true;
          resolve();
        } catch (problem) {
          await session.release();
          status(problem.message, "warn");
        } finally {
          takeover.disabled = false;
        }
      };
    });
  }
  session.report();
  layoutControls();
  bindTouch($("touch-controls"), (key, value) => emulator?.gameManager.simulateInput(0, key, value));

  let syncing = 0;
  let previousFrame;
  let previousTime;
  function measureSpeed() {
    if (!emulator) return;
    const count = emulator.gameManager.getFrameNum();
    const now = performance.now();
    if (document.hidden || emulator.paused || count < previousFrame) {
      previousFrame = undefined;
      $("emulation-rate").hidden = true;
      return;
    }
    if (previousFrame !== undefined && now - previousTime > 1000) {
      const fps = (count - previousFrame) * 1000 / (now - previousTime);
      $("emulation-rate").textContent = "エミュレータの動作速度 " + fps.toFixed(1) + " fps";
      $("emulation-rate").hidden = false;
    }
    if (previousFrame === undefined || now - previousTime > 1000) {
      previousFrame = count;
      previousTime = now;
    }
  }

  function tick(force = false) {
    measureSpeed();
    if (leaving || (syncing && !force)) return Promise.resolve(false);
    syncing++;
    return session.run(async () => {
      if (emulator && !session.replaced) {
        try {
          const data = snapshot(emulator);
          if (!session.current?.save && !session.pending && !session.baseline?.save &&
              data.save && !data.rtc && bytes(data.save).every(value => value === 255)) {
            session.baseline = data;
          } else {
            await session.capture(data);
          }
        } catch (error) {
          errorMessage = "通常セーブを読み取れません: " + error.message;
          status(errorMessage, "warn");
          return false;
        }
      }
      return session.sync(force);
    }).finally(() => { syncing--; });
  }

  const timer = setInterval(() => tick(), 4000);
  window.addEventListener("online", () => tick(true));
  document.addEventListener("visibilitychange", () => tick(!document.hidden));
  $("sync").onclick = () => tick(true);
  $("use-server").onclick = async () => {
    if (!confirm("未同期分を破棄し、Macの通常セーブから開き直しますか？")) return;
    leaving = true;
    clearInterval(timer);
    await session.run(async () => {
      delete session.record.pending;
      delete session.record.attempted;
      await session.persist();
      await session.release();
    });
    location.reload();
  };
  async function leave(destination) {
    if (leaving) return;
    $("back").disabled = true;
    const wasRunning = emulator && !emulator.paused;
    if (wasRunning) emulator.pause();
    await tick(true);
    if (session.pending && !confirm(session.localFailed ?
      "未同期セーブがメモリにのみ残っています。画面を閉じると失われます。一覧に戻りますか？" :
      "未同期セーブを端末に保持しました。一覧に戻りますか？")) {
      $("back").disabled = false;
      if (wasRunning) emulator.play();
      return;
    }
    leaving = true;
    clearInterval(timer);
    await session.release();
    location.assign(destination);
  }
  $("back").onclick = () => leave("/");
  $("video-mode").hidden = game.system !== "gba";
  const alternate = new URL(location.href);
  if (alternate.searchParams.has("video")) {
    alternate.searchParams.delete("video");
    $("video-mode").textContent = "標準表示で開き直す";
  } else {
    alternate.searchParams.set("video", "webgl2");
  }
  $("video-mode").onclick = () => leave(alternate.href);
  const audioMode = new URL(launch);
  if (silent) {
    audioMode.searchParams.delete("sound");
    $("audio-mode").textContent = "音声ありで開き直す";
  } else {
    audioMode.searchParams.set("sound", "off");
  }
  $("audio-mode").onclick = () => leave(audioMode.href);

  function failed(message) {
    errorMessage = message;
    status(message, "warn");
    clearInterval(timer);
    void session.release();
  }

  boot(game, version, session.initial, ready => {
    try {
      session.baseline = snapshot(ready);
    } catch (error) {
      ready.pause();
      failed("通常セーブの初期化に失敗しました: " + error.message);
      return;
    }
    emulator = ready;
    if (!silent) bindAudioResume(emulator, $("audio-resume"));
    if (launch.searchParams.has("diag")) {
      session.heartbeatPath = () => {
        const frame = emulator.gameManager.getFrameNum();
        const audio = silent ? "off" : audioContext(emulator)?.state || "unavailable";
        return session.path + "/session?frames=" + frame + "&audio=" + encodeURIComponent(audio);
      };
    }
    write("recent", {...read("recent", {}), [game.id]: Date.now()});
    $("touch-controls").hidden = false;
    for (const id of ["sync", "pause", "speed", "remap", "reset", "import"]) $(id).disabled = false;
    $("volume").disabled = silent;
    bindGameOptions(game, session, emulator, tick);
    void renderStates(game, version, session, emulator, tick);
    void tick();
  }, failed);
}

function bindGameOptions(game, session, emulator, tick) {
  $("pause").onclick = () => {
    emulator.togglePlaying();
    $("pause").textContent = emulator.paused ? "再開" : "一時停止";
  };
  $("speed").onclick = () => {
    const active = $("speed").getAttribute("aria-pressed") !== "true";
    emulator.gameManager.toggleFastForward(active ? 1 : 0);
    $("speed").setAttribute("aria-pressed", active);
  };
  $("volume").value = read("volume", 0.7);
  emulator.setVolume(Number($("volume").value));
  $("volume").oninput = () => {
    emulator.setVolume(Number($("volume").value));
    write("volume", $("volume").value);
  };
  $("remap").onclick = () => {
    $("panel").close();
    emulator.elements.bottomBar.gamepad[0].click();
  };
  $("reset").onclick = async () => {
    $("panel").close();
    const synced = await tick(true);
    if (synced || !session.localFailed || !session.pending) emulator.gameManager.restart();
  };
  $("import").onchange = async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file || !confirm("このゲームのMacセーブをファイルで更新しますか？")) return;
    const wasRunning = !emulator.paused;
    emulator.pause();
    try {
      if (!await tick(true)) throw new Error("通常セーブの同期後に読み込んでください");
      const data = new Uint8Array(await file.arrayBuffer());
      const before = snapshot(emulator);
      const expected = before.save || session.current.save;
      if (!data.length || data.length > 256 * 1024 || (expected && bytes(expected).length !== data.length)) {
        throw new Error("このコアのセーブとサイズが一致しません");
      }
      await session.run(async () => {
        await session.capture({save: base64(data), rtc: session.current.rtc});
        if (!await session.sync(true)) {
          session.baseline = before;
          throw new Error("Macに送信できません。未同期データを保持しました。");
        }
        emulator.gameManager.writeFile(emulator.gameManager.getSaveFilePath(), data);
        emulator.gameManager.loadSaveFiles();
        emulator.gameManager.restart();
        session.baseline = snapshot(emulator);
      });
      $("panel").close();
    } catch (error) {
      alert(error.message);
    } finally {
      if (wasRunning) emulator.play();
    }
  };
}
