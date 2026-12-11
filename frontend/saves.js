export const same = (a, b) => a?.save === b?.save && a?.rtc === b?.rtc;
export const bytes = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

export function base64(data) {
  if (!data?.length) return null;
  let binary = "";
  for (let offset = 0; offset < data.length; offset += 8192) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

let database;
function db() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const open = indexedDB.open("retroserver", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("saves");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new Error("端末の保存領域を開けません"));
    });
  }
  return database;
}

async function replica(id, value, claim = false) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("saves", value === undefined ? "readonly" : "readwrite");
    const store = transaction.objectStore("saves");
    const read = store.get(id);
    let persisted = false;
    if (value !== undefined) {
      read.onsuccess = () => {
        if (claim || !read.result?.owner || read.result.owner === value.owner) {
          store.put(value, id);
          persisted = true;
        }
      };
    }
    transaction.oncomplete = () => resolve(value === undefined ? read.result : persisted);
    transaction.onabort = transaction.onerror = () => reject(transaction.error || read.error);
  });
}

export async function api(path, {timeout = 6000, ...options} = {}) {
  let response;
  try {
    response = await fetch(path, {...options, cache: "no-store",
      signal: AbortSignal.timeout(timeout),
      headers: {"X-Retro-Client": "1", ...options.headers}});
  } catch {
    throw Object.assign(new Error("Macに接続できません"), {offline: true});
  }
  if (!response.ok) {
    const isJson = response.headers.get("content-type")?.includes("application/json");
    const detail = isJson ? (await response.json()).detail : await response.text();
    throw Object.assign(new Error(typeof detail === "string" ? detail : "通信エラー"), {status: response.status, code: response.headers.get("x-retro-conflict")});
  }
  return response;
}

export class SaveSession {
  constructor(game, notify) {
    this.id = game.id;
    this.path = "/api/games/" + game.id;
    this.notify = notify;
    this.token = "";
    this.record = {};
    this.online = false;
    this.conflict = false;
    this.queue = Promise.resolve();
    this.lastContact = 0;
  }

  get current() { return this.record.current; }
  get pending() { return this.record.pending; }
  get initial() { return this.pending || this.current; }

  async open(offlineReady, takeover = false) {
    if (navigator.locks) {
      await new Promise((resolve, reject) => {
        navigator.locks.request("retro-play-" + this.id, takeover ? {steal: true} : {ifAvailable: true}, lock => {
          if (!lock) {
            reject(Object.assign(new Error("このブラウザの別タブでプレイ中です。"), {code: "lease-busy"}));
            return;
          }
          return new Promise(release => {
            this.releaseLocal = release;
            resolve();
          });
        }).catch(reject);
      });
    }
    try {
      this.record = (await replica(this.id)) || {};
    } catch {
      this.localFailed = true;
    }
    try {
      await this.connect(true, takeover);
    } catch (error) {
      if (takeover || !error.offline || !offlineReady || !this.current) throw error;
      this.report();
    }
  }

  headers(extra) {
    return {"X-Retro-Lease": this.token, ...extra};
  }

  async persist(claim = false) {
    if (this.token) this.record.owner = this.token;
    try {
      this.localFailed = !await replica(this.id, this.record, claim);
    } catch {
      this.localFailed = true;
    }
  }

  async connect(opening = false, takeover = false) {
    const result = await api(this.path + "/session", {
      method: "POST", headers: this.headers(takeover ? {"X-Retro-Takeover": "1"} : undefined)
    }).then(response => response.json());
    this.token = result.token;
    this.online = true;
    this.lastContact = Date.now();
    const remote = result.current;
    if (takeover) {
      if (this.pending) this.record.recovered = this.pending;
      delete this.record.pending;
    }
    if (!takeover && this.current && remote.revision !== this.current.revision) {
      if (this.pending && same(this.pending, remote)) {
        delete this.record.pending;
      } else if (this.record.attempted && same(this.record.attempted, remote)) {
        // The server committed a previous attempt whose response was lost.
      } else if (!opening || this.pending) {
        this.conflict = true;
        this.conflictMessage = "別の端末がMacのセーブを更新しました。未同期セーブを書き出してから開き直してください。";
        await this.persist(true);
        return;
      }
    }
    this.record.current = remote;
    delete this.record.attempted;
    await this.persist(true);
  }

  run(work) {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  async capture(snapshot) {
    if (!snapshot?.save || same(this.baseline, snapshot)) return;
    this.baseline = snapshot;
    this.record.pending = snapshot;
    await this.persist();
  }

  async sync(force = false) {
    if (this.conflict) {
      this.report();
      return false;
    }
    try {
      if (!this.online || !this.token) await this.connect();
      if (this.conflict) {
        this.report();
        return false;
      }
      if (this.pending) {
        const draft = this.pending;
        this.record.attempted = draft;
        await this.persist();
        this.record.current = await api(this.path + "/save", {
          method: "PUT",
          headers: this.headers({"If-Match": this.current.revision, "Content-Type": "application/json"}),
          body: JSON.stringify(draft)
        }).then(response => response.json());
        delete this.record.pending;
        delete this.record.attempted;
        this.lastContact = Date.now();
        await this.persist();
      } else if (force || Date.now() - this.lastContact > 14000) {
        await api(this.heartbeatPath?.() || this.path + "/session", {method: "PATCH", headers: this.headers()});
        this.lastContact = Date.now();
      }
      this.report();
      return true;
    } catch (error) {
      this.online = false;
      if (error.code === "lease-replaced") {
        this.replaced = true;
        this.conflict = true;
        this.conflictMessage = error.message + " このタブの未同期セーブは設定から書き出せます。";
        this.releaseLocal?.();
      }
      this.report(error.message);
      return false;
    }
  }

  report(detail) {
    let message, kind;
    if (this.conflict) {
      message = this.conflictMessage;
      kind = "warn";
    } else if (!this.online) {
      message = this.pending ? "未同期 · " + (this.localFailed ? "メモリのみ。書き出してください" : "端末に一時保存済み") : "Macと切断中";
      if (detail) message += " · " + detail;
      kind = "warn";
    } else if (this.current?.updated) {
      message = "Mac保存済み · " + new Date(this.current.updated).toLocaleString("ja-JP");
      kind = "saved";
    } else {
      message = "Macに接続中 · ゲーム内でセーブしてください";
      kind = "";
    }
    this.notify(message, kind);
  }

  async release() {
    if (this.token) {
      try {
        await api(this.path + "/session", {method: "DELETE", headers: this.headers(), keepalive: true});
      } catch { /* The lease expires on the Mac. */ }
    }
    this.releaseLocal?.();
  }
}
