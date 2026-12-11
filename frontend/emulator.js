import {base64, bytes} from "./saves.js?v=10";

export function boot(game, version, save, started, failed) {
  let expectedPath;
  const launch = new URLSearchParams(location.search);
  const silent = launch.get("sound") === "off";
  const corePath = "/emulator/" + version + "/";
  Object.assign(window, {
    EJS_player: "#emulator",
    EJS_core: game.core,
    EJS_controlScheme: game.system === "gba" ? "gba" : "gb",
    EJS_pathtodata: corePath,
    EJS_gameName: game.id,
    EJS_gameUrl: game.url,
    EJS_threads: false,
    EJS_startOnLoaded: false,
    EJS_startButtonName: "ゲームを開始",
    EJS_disableAutoLang: false,
    EJS_language: "ja-JA",
    EJS_disableDatabases: true,
    EJS_defaultOptions: {"virtual-gamepad": "disabled", "save-save-interval": "0"},
    EJS_Buttons: {saveSavFiles: false, loadSavFiles: false, saveState: false, loadState: false,
      exitEmulation: false, netplay: false, fullscreen: false},
    EJS_ready() {
      const emulator = window.EJS_emulator;
      // The stock mobile Safari audio prompt covers the canvas while waiting
      // for an AudioContext created asynchronously during core startup.
      if (emulator.isSafari && emulator.isMobile) {
        emulator.checkStarted = () => {};
      }
      if (game.system === "gba" && emulator.supportsWebgl2 &&
          launch.get("video") === "webgl2") {
        emulator.webgl2Enabled = true;
      }
      const applyOption = emulator.handleSpecialOptions.bind(emulator);
      emulator.handleSpecialOptions = (option, value) => {
        // The built-in toggle can be absent when the first touch arrives
        // after EmulatorJS detects the available input devices.
        if (option === "menu-bar-button" && !emulator.elements.menuToggle) return;
        applyOption(option, value);
      };
      const nativeError = emulator.startGameError.bind(emulator);
      emulator.startGameError = message => {
        failed(message);
        nativeError(message);
      };
      // EmulatorJS 4.2.3 writes this event before RetroArch opens cartridge RAM.
      emulator.on("saveDatabaseLoaded", fs => {
        try {
          const suffix = emulator.saveFileExt || "srm";
          const path = "/data/saves/" + game.id + "." + suffix;
          expectedPath = path;
          const rtc = "/data/saves/" + game.id + ".rtc";
          for (const file of [path, rtc]) {
            if (fs.analyzePath(file).exists) fs.unlink(file);
          }
          if (save?.save) fs.writeFile(path, bytes(save.save));
          if (save?.rtc) fs.writeFile(rtc, bytes(save.rtc));
          const config = "/home/web_user/.config/retroarch/retroarch.cfg";
          const text = fs.readFile(config, {encoding: "utf8"});
          const settings = text.replace("block_sram_overwrite = false", "block_sram_overwrite = true");
          const overrides = ['sort_savefiles_enable = "false"', 'sort_savefiles_by_content_enable = "false"'];
          if (emulator.isSafari && emulator.isMobile || silent) overrides.push('audio_sync = "false"');
          if (silent) overrides.push('audio_enable = "false"');
          fs.writeFile(config, settings + "\n" + overrides.join("\n") + "\n");
        } catch (error) {
          emulator.startGame = () => failed("Macのセーブを読み込めません: " + error.message);
        }
      });
    },
    EJS_onGameStart() {
      const emulator = window.EJS_emulator;
      const manager = emulator.gameManager;
      const path = manager.getSaveFilePath();
      if ((path || save?.save) && path !== expectedPath) {
        emulator.pause();
        failed("コアのセーブ先を確認できません。上書きを停止しました。");
        return;
      }
      started(emulator);
    }
  });
  // The official npm package ships the readable scripts.
  window.EJS_paths = {"emulator.min.css": corePath + "emulator.css",
    "emulator.min.js": corePath + "emulator.bundle.js"};
  const script = document.createElement("script");
  script.src = corePath + "loader.js";
  script.onerror = () => failed("EmulatorJSを読み込めません。Macで start.sh を確認してください。");
  document.head.appendChild(script);
}

export function audioContext(emulator) {
  const audio = emulator.Module.AL?.currentCtx;
  return audio?.audioCtx || Object.values(audio?.sources || {})[0]?.gain?.context;
}

export function bindAudioResume(emulator, button) {
  if (!emulator.isSafari || !emulator.isMobile) return;
  const context = audioContext(emulator);
  if (!context) return;

  const update = () => {
    button.hidden = context.state === "running" || context.state === "closed";
  };
  button.onclick = () => { void context.resume().then(update, update); };
  context.addEventListener("statechange", update);
  document.addEventListener("visibilitychange", update);
  update();
}

export function snapshot(emulator) {
  const manager = emulator.gameManager;
  const path = manager.getSaveFilePath();
  if (!path) return {save: null, rtc: null};
  const data = manager.getSaveFile();
  const rtcPath = path.replace(/\.[^.]+$/, ".rtc");
  const rtc = rtcPath && manager.FS.analyzePath(rtcPath).exists ? manager.FS.readFile(rtcPath) : null;
  return {save: base64(data), rtc: base64(rtc)};
}

export function bindTouch(element, send) {
  // WebKit can still zoom double taps on positioned controls. Consume the
  // native gesture here while Pointer Events continue to deliver game input.
  const blockTouchGesture = event => {
    if (event.cancelable) event.preventDefault();
  };
  for (const name of ["touchstart", "touchmove", "touchend"]) {
    element.addEventListener(name, blockTouchGesture, {passive: false});
  }

  const pointers = new Map();
  let active = new Set();

  function update(event, target) {
    if (target.id === "dpad") {
      const box = target.getBoundingClientRect();
      const x = 2 * (event.clientX - box.left) / box.width - 1;
      const y = 2 * (event.clientY - box.top) / box.height - 1;
      const keys = [];
      if (Math.abs(x) > .23 && Math.abs(x) >= Math.abs(y) * .55) keys.push(x > 0 ? 7 : 6);
      if (Math.abs(y) > .23 && Math.abs(y) >= Math.abs(x) * .55) keys.push(y > 0 ? 5 : 4);
      pointers.set(event.pointerId, keys);
    } else {
      pointers.set(event.pointerId, [Number(target.dataset.key)]);
    }
    emit();
  }

  function emit() {
    const next = new Set([...pointers.values()].flat());
    for (const key of new Set([...active, ...next])) {
      if (active.has(key) !== next.has(key)) {
        send(key, next.has(key) ? 1 : 0);
        element.querySelector('[data-key="' + key + '"]')?.toggleAttribute("data-active", next.has(key));
      }
    }
    active = next;
  }

  for (const target of element.querySelectorAll(".pad, .dpad")) {
    target.addEventListener("pointerdown", event => {
      event.preventDefault();
      target.setPointerCapture(event.pointerId);
      update(event, target);
    });
    target.addEventListener("pointermove", event => {
      if (pointers.has(event.pointerId)) update(event, target);
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
      target.addEventListener(name, event => {
        pointers.delete(event.pointerId);
        emit();
      });
    }
  }
  const clear = () => {
    pointers.clear();
    emit();
  };
  window.addEventListener("blur", clear);
}
