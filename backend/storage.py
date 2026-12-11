import base64
from datetime import datetime, timezone
import fcntl
import json
import os
import re
from pathlib import Path
import shutil
import tempfile
from threading import RLock
import time
from uuid import uuid4


def now():
    return datetime.now(timezone.utc).isoformat()


def atomic(path, contents, *, replace=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(contents)
            handle.flush()
            os.fsync(handle.fileno())
            if replace:
                os.replace(temporary, path)
            else:
                os.link(temporary, path)
            # macOS and Linux support opening a directory for fsync.
            descriptor = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
        finally:
            temporary.unlink(missing_ok=True)


def encode(contents):
    return base64.b64encode(contents).decode("ascii")


class Conflict(Exception):
    code = "conflict"


class LeaseBusy(Conflict):
    code = "lease-busy"


class LeaseReplaced(Conflict):
    code = "lease-replaced"


class Store:
    def __init__(self, root, generations=10, lease_seconds=45):
        self.root = root
        self.generations = generations
        self.lease_seconds = lease_seconds
        self.lock = RLock()
        self.leases = {}
        self.replaced_tokens = set()
        self.process_lock = None

    def open(self):
        directory = self.root / "metadata"
        directory.mkdir(parents=True, exist_ok=True)
        handle = (directory / "server.lock").open("a")
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            raise RuntimeError("このデータフォルダは別のRetroServerで使用中です") from None
        self.process_lock = handle

    def close(self):
        if self.process_lock:
            self.process_lock.close()
            self.process_lock = None

    def acquire(self, game, token, *, takeover=False):
        with self.lock:
            lease = self.leases.get(game)
            if takeover:
                if lease:
                    self.replaced_tokens.add(lease[0])
                token = None
            else:
                self.check_replaced(token)
                if lease and lease[1] > time.monotonic() and lease[0] != token:
                    raise LeaseBusy("別の端末またはタブでプレイ中です。")
            token = lease[0] if lease and lease[0] == token else uuid4().hex
            self.leases[game] = (token, time.monotonic() + self.lease_seconds)
            return token

    def check_replaced(self, token):
        if token in self.replaced_tokens:
            raise LeaseReplaced("別の端末またはタブにプレイ権を引き継ぎました。")

    def require(self, game, token):
        self.check_replaced(token)
        lease = self.leases.get(game)
        if not lease or lease[0] != token or lease[1] <= time.monotonic():
            raise Conflict("プレイ権が切れました。同期して再接続してください。")
        self.leases[game] = (token, time.monotonic() + self.lease_seconds)

    def release(self, game, token):
        with self.lock:
            lease = self.leases.get(game)
            if lease and lease[0] == token:
                del self.leases[game]

    def _current(self, game):
        folder = self.root / "saves" / game
        pointer = folder / "current.json"
        if not pointer.is_file():
            return {"revision": "0", "updated": None, "save": None, "rtc": None}
        meta = json.loads(pointer.read_bytes())
        generation = folder / meta["revision"]
        rtc_path = generation / "game.rtc"
        return dict(meta, save=encode((generation / "game.sav").read_bytes()),
                    rtc=encode(rtc_path.read_bytes()) if rtc_path.is_file() else None)

    def current(self, game):
        with self.lock:
            return self._current(game)

    def write(self, game, token, revision, save, rtc):
        with self.lock:
            self.require(game, token)
            old = self._current(game)
            if old["save"] == encode(save) and old["rtc"] == (encode(rtc) if rtc is not None else None):
                return old
            if old["revision"] != revision:
                raise Conflict("Macに新しいセーブがあります。未同期データを手元に書き出してください。")
            folder = self.root / "saves" / game
            backup = self.root / "backups" / game / "save"
            if old["revision"] != "0":
                previous = folder / old["revision"]
                archived = backup / old["revision"]
                atomic(archived / "game.sav", (previous / "game.sav").read_bytes())
                if (previous / "game.rtc").is_file():
                    atomic(archived / "game.rtc", (previous / "game.rtc").read_bytes())
                atomic(archived / "metadata.json", json.dumps({
                    "revision": old["revision"], "updated": old["updated"]
                }).encode())
            meta = {"revision": uuid4().hex, "updated": now()}
            generation = folder / meta["revision"]
            atomic(generation / "game.sav", save)
            if rtc is not None:
                atomic(generation / "game.rtc", rtc)
            atomic(folder / "current.json", json.dumps(meta).encode())
            # The pointer is durable. Extra generations after an interruption are harmless.
            for item in folder.iterdir():
                if item.is_dir() and item != generation and re.fullmatch("[0-9a-f]{32}", item.name):
                    shutil.rmtree(item, ignore_errors=True)
            self.prune(backup)
            return self._current(game)

    def prune(self, folder):
        if not folder.is_dir():
            return
        try:
            generations = sorted(folder.iterdir(), key=lambda item: item.stat().st_mtime_ns, reverse=True)
            for item in generations[self.generations:]:
                if item.is_dir():
                    shutil.rmtree(item)
                else:
                    item.unlink()
        except OSError:
            # An extra backup is preferable to treating a committed save as failed.
            pass

    def state(self, game, slot):
        with self.lock:
            path = self.root / "states" / game / f"{slot}.state"
            if not path.is_file():
                return None
            with path.open("rb") as source:
                return json.loads(source.readline()), source.read()

    def write_state(self, game, token, slot, core, version, data):
        with self.lock:
            self.require(game, token)
            path = self.root / "states" / game / f"{slot}.state"
            backup = self.root / "backups" / game / f"state-{slot}"
            if path.is_file():
                atomic(backup / f"{time.time_ns()}.state", path.read_bytes())
            meta = {"slot": slot, "core": core, "version": version, "updated": now()}
            atomic(path, json.dumps(meta).encode() + b"\n" + data)
            self.prune(backup)
            return meta
