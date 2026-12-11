import hashlib
import os
from pathlib import Path
from threading import RLock

from .storage import atomic
from .systems import system_for, SYSTEMS

ROM_LIMIT = 32 * 1024 * 1024


def signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class Library:
    def __init__(self, root):
        self.root = root
        self.lock = RLock()
        self.by_path = {}
        self.by_id = {}

    def scan(self):
        with self.lock:
            by_path = {}
            by_id = {}
            for directory, _, names in os.walk(self.root):
                for name in sorted(names):
                    path = Path(directory) / name
                    if path.suffix.lower().lstrip(".") not in SYSTEMS or path.is_symlink():
                        continue
                    try:
                        info = path.stat()
                        if not path.is_file() or info.st_size > ROM_LIMIT:
                            continue
                        stamp = signature(info)
                        cached = self.by_path.get(path)
                        if cached and cached[0] == stamp:
                            game = cached[1]
                        else:
                            with path.open("rb") as source:
                                system = system_for(path, source.read(0x150))
                                if not system:
                                    continue
                                source.seek(0)
                                digest = hashlib.file_digest(source, "sha256").hexdigest()
                                if signature(os.fstat(source.fileno())) != stamp:
                                    continue
                                source.seek(0)
                                title, code = system.header(source.read(0x150))
                            game = {
                                "id": digest, "title": title or path.stem, "filename": name,
                                "code": code, "system": system.extension, "core": system.core,
                                "width": system.width, "height": system.height, "size": info.st_size,
                                "url": f"/rom/{digest}.{system.extension}",
                            }
                    except OSError:
                        continue
                    by_path[path] = (stamp, game)
                    by_id.setdefault(game["id"], (path, stamp, game))
            self.by_path = by_path
            self.by_id = by_id
            return sorted((item[2] for item in by_id.values()), key=lambda game: game["title"].casefold())

    def add(self, filename, contents):
        if (not filename or len(filename.encode("utf-8")) > 180
                or "/" in filename or chr(92) in filename or not filename.isprintable()):
            raise ValueError("ROMのファイル名が無効です")
        name = Path(filename)
        system = system_for(name, contents[:0x150])
        if not system or not valid_header(system, contents) or len(contents) > ROM_LIMIT:
            raise ValueError("有効な未圧縮の .gba、.gbc、.gb ROMを選んでください")
        digest = hashlib.sha256(contents).hexdigest()
        with self.lock:
            existing = self.get(digest)
            if existing:
                return {"added": False, "game": existing[2]}
            folder = self.root / system.extension
            folder.mkdir(parents=True, exist_ok=True)
            if folder.is_symlink():
                raise OSError("ROM folder cannot be a symbolic link")
            target = folder / f"{name.stem}.{system.extension}"
            try:
                atomic(target, contents, replace=False)
            except FileExistsError:
                target = folder / f"{name.stem}-{digest[:12]}.{system.extension}"
                atomic(target, contents, replace=False)
            saved = self.get(digest)
            if not saved:
                raise OSError("The saved ROM can no longer be read")
            return {"added": True, "game": saved[2]}

    def get(self, digest):
        with self.lock:
            try:
                path, stamp, game = self.by_id[digest]
                if not path.is_symlink() and signature(path.stat()) == stamp:
                    return path, stamp, game
            except (KeyError, OSError):
                pass
            self.scan()
            return self.by_id.get(digest)


def valid_header(system, contents):
    if system.extension == "gba":
        return contents[0xB2] == 0x96 and contents[0xBD] == ((-sum(contents[0xA0:0xBD]) - 0x19) & 0xFF)
    return contents[0x14D] == ((-sum(contents[0x134:0x14D]) - 25) & 0xFF)
