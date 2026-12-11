"""Install the official, versioned npm packages without requiring Node."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import tarfile
import tempfile
from urllib.request import urlopen

VERSION = "4.2.3"
ROOT = Path(__file__).resolve().parent
REGISTRY = "https://registry.npmjs.org/"


def package(name):
    url = REGISTRY + "@emulatorjs%2f" + name + "/" + VERSION
    with urlopen(url, timeout=45) as response:
        meta = json.load(response)
    archive = meta["dist"]["tarball"]
    if not archive.startswith(REGISTRY) or meta["version"] != VERSION:
        raise RuntimeError(f"Unexpected npm metadata: {name}")
    with urlopen(archive, timeout=60) as response:
        blob = response.read()
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(blob).digest()).decode()
    if integrity != meta["dist"]["integrity"]:
        raise RuntimeError(f"Integrity check failed: {name}")
    return tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz")


def bundle_scripts(target):
    # Match loader.js's source order. Keep the original source files available.
    names = ("emulator.js", "nipplejs.js", "shaders.js", "storage.js", "gamepad.js",
             "GameManager.js", "socket.io.min.js", "compression.js")
    temporary = target / ".bundle.tmp"
    text = ";\n".join((target / "src" / name).read_text(encoding="utf-8") for name in names)
    text += ";\nEmulatorJS.prototype.checkForUpdates = function () {};\n"
    temporary.write_text(text, encoding="utf-8")
    temporary.replace(target / "emulator.bundle.js")


def install():
    target = ROOT / VERSION
    if (target / ".ready").is_file():
        if not (target / "emulator.bundle.js").is_file():
            bundle_scripts(target)
        return
    with tempfile.TemporaryDirectory(dir=ROOT) as temporary:
        stage = Path(temporary) / VERSION
        for name in ("emulatorjs", "core-mgba", "core-gambatte"):
            with package(name) as source:
                for member in source:
                    archive_path = PurePosixPath(member.name)
                    if not member.isfile() or archive_path.is_absolute() or ".." in archive_path.parts:
                        continue
                    relative = archive_path.relative_to("package")
                    if name == "emulatorjs":
                        if relative.parts[0] not in ("data", "LICENSE"):
                            continue
                        if relative.parts[0] == "data":
                            relative = relative.relative_to("data")
                    else:
                        if relative.parts[0] != "reports" and (
                            relative.suffix != ".data" or "-thread" in relative.name
                        ):
                            continue
                        relative = PurePosixPath("cores") / relative
                    out = stage / relative
                    out.parent.mkdir(parents=True, exist_ok=True)
                    with source.extractfile(member) as content, out.open("wb") as destination:
                        shutil.copyfileobj(content, destination)
        bundle_scripts(stage)
        (stage / ".ready").write_text(VERSION)
        try:
            os.rename(stage, target)
        except OSError:
            if not (target / ".ready").is_file():
                raise
    print(f"EmulatorJS {VERSION} / mGBA / Gambatte を配置しました")


if __name__ == "__main__":
    install()
