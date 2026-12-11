from contextlib import asynccontextmanager
import base64
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
from urllib.parse import unquote

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from .library import Library, ROM_LIMIT, signature
from .storage import Conflict, Store

ROOT = Path(__file__).resolve().parents[1]
VERSION = "4.2.3"
EMULATOR = ROOT / "emulator" / VERSION
GAME_ID = re.compile("[a-f0-9]{64}")
REVISION = re.compile("0|[a-f0-9]{32}")
LAN = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fd00::/8", "169.254.0.0/16")))


def make_app(data=None, roms=None, emulator=EMULATOR):
    data = Path(data or os.getenv("RETRO_DATA", ROOT / "data")).resolve()
    roms = Path(roms or os.getenv("RETRO_ROMS", data / "roms")).resolve()
    library, store = Library(roms), Store(data)

    @asynccontextmanager
    async def lifespan(app):
        if not roms.exists():
            for name in ("gba", "gb", "gbc"):
                (roms / name).mkdir(parents=True, exist_ok=True)
        store.open()
        try:
            yield
        finally:
            store.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def protect(request, call_next):
        if request.client and not allowed_client(request.client.host):
            return Response("Local network only", 403)
        if not allowed_host(request.url.hostname):
            return Response("Invalid host", 400)
        if request.method not in ("GET", "HEAD"):
            origin = request.headers.get("origin")
            expected = f"{request.url.scheme}://{request.url.netloc}"
            if request.headers.get("x-retro-client") != "1" or (origin and origin != expected):
                return Response("Invalid application origin", 403)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self' blob: 'unsafe-eval'; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "worker-src 'self' blob:; media-src 'self' blob:; connect-src 'self' blob:; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        )
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(Conflict)
    async def conflict_handler(request, exception):
        return Response(str(exception), 409, media_type="text/plain", headers={"X-Retro-Conflict": exception.code})

    def lookup(game_id):
        result = library.get(game_id) if GAME_ID.fullmatch(game_id) else None
        if result is None:
            raise HTTPException(404, "ROMが見つかりません")
        return result

    @app.get("/")
    @app.get("/play")
    def shell():
        return FileResponse(ROOT / "frontend" / "index.html", headers={"Cache-Control": "no-cache"})

    @app.get("/sw.js")
    def service_worker():
        return FileResponse(ROOT / "frontend" / "sw.js", headers={"Cache-Control": "no-cache"})

    @app.get("/api/library")
    def list_roms():
        return {"games": library.scan(), "version": VERSION}

    @app.post("/api/roms")
    async def upload_rom(request: Request):
        size = request.headers.get("content-length", "")
        if size.isdecimal() and int(size) > ROM_LIMIT:
            raise HTTPException(413, "ROMは1本あたり32 MiBまでです")
        contents = await limited_body(request, ROM_LIMIT)
        try:
            filename = unquote(request.headers.get("x-retro-filename", ""), errors="strict")
            return await run_in_threadpool(library.add, filename, contents)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        except OSError:
            raise HTTPException(409, "MacのROMフォルダに保存できませんでした") from None

    @app.get("/api/emulator-files")
    def emulator_files(core: str):
        if core not in ("mgba", "gambatte"):
            raise HTTPException(404)
        return [f"/emulator/{VERSION}/{path.relative_to(emulator).as_posix()}"
                for path in sorted(emulator.rglob("*")) if path.is_file() and path.name != ".ready"
                and ("cores" not in path.relative_to(emulator).parts or path.name.startswith(core))]

    @app.api_route("/rom/{game_id}.{extension}", methods=["GET", "HEAD"])
    def get_rom(game_id: str, extension: str, request: Request):
        path, stamp, game = lookup(game_id)
        if extension != game["system"]:
            raise HTTPException(404)
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError:
            raise HTTPException(404) from None
        source = os.fdopen(descriptor, "rb")
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or signature(info) != stamp:
            source.close()
            raise HTTPException(409, "ROMが更新されました。一覧を再読み込みしてください。")
        headers = {"Content-Length": str(info.st_size), "ETag": f'"{game_id}"',
                   "Cache-Control": "private, max-age=31536000, immutable"}
        if request.method == "HEAD" or request.headers.get("if-none-match") == headers["ETag"]:
            source.close()
            status = 304 if request.method != "HEAD" else 200
            return Response(status_code=status, headers=headers, media_type="application/octet-stream")

        def chunks():
            with source:
                while chunk := source.read(256 * 1024):
                    yield chunk

        return StreamingResponse(chunks(), headers=headers, media_type="application/octet-stream")

    @app.post("/api/games/{game_id}/session")
    def acquire(game_id: str, request: Request):
        lookup(game_id)
        with store.lock:
            token = store.acquire(game_id, lease(request), takeover=request.headers.get("x-retro-takeover") == "1")
            return {"token": token, "current": store.current(game_id)}

    @app.patch("/api/games/{game_id}/session")
    def heartbeat(game_id: str, request: Request):
        lookup(game_id)
        with store.lock:
            store.require(game_id, lease(request))
        return Response(status_code=204)

    @app.delete("/api/games/{game_id}/session")
    def release(game_id: str, request: Request):
        lookup(game_id)
        store.release(game_id, lease(request))
        return Response(status_code=204)

    @app.get("/api/games/{game_id}/save")
    def export_save(game_id: str, part: str = "save"):
        lookup(game_id)
        if part not in ("save", "rtc"):
            raise HTTPException(404)
        result = store.current(game_id)
        if result[part] is None:
            raise HTTPException(404, "セーブがありません")
        ext = "sav" if part == "save" else "rtc"
        return Response(base64.b64decode(result[part]), media_type="application/octet-stream",
                        headers={"Content-Disposition": f'attachment; filename="{game_id}.{ext}"'})

    @app.put("/api/games/{game_id}/save")
    async def upload(game_id: str, request: Request):
        await run_in_threadpool(lookup, game_id)
        revision = request.headers.get("if-match", "").strip('"')
        if not REVISION.fullmatch(revision):
            raise HTTPException(428, "セーブのリビジョンが必要です")
        try:
            payload = json.loads(await limited_body(request, 400 * 1024))
            save = decode(payload["save"], 256 * 1024)
            rtc = decode(payload["rtc"], 4096) if payload.get("rtc") is not None else None
        except (TypeError, KeyError, ValueError):
            raise HTTPException(422, "無効なセーブデータです") from None
        return await run_in_threadpool(store.write, game_id, lease(request), revision, save, rtc)

    @app.get("/api/games/{game_id}/states")
    def states(game_id: str):
        game = lookup(game_id)[2]
        return [dict(record[0], compatible=compatible(record[0], game))
                for slot in range(1, 6) if (record := store.state(game_id, slot))]

    @app.get("/api/games/{game_id}/states/{slot}")
    def get_state(game_id: str, slot: int, request: Request):
        game = lookup(game_id)[2]
        check_slot(slot)
        with store.lock:
            store.require(game_id, lease(request))
            record = store.state(game_id, slot)
        if not record:
            raise HTTPException(404, "空のスロットです")
        meta, contents = record
        if not compatible(meta, game) or request.headers.get("x-retro-core") != meta["core"] or request.headers.get("x-retro-version") != meta["version"]:
            raise HTTPException(409, "このコアでは読み込めないステートです")
        return Response(contents, media_type="application/octet-stream")

    @app.put("/api/games/{game_id}/states/{slot}")
    async def put_state(game_id: str, slot: int, request: Request):
        game = (await run_in_threadpool(lookup, game_id))[2]
        check_slot(slot)
        contents = await limited_body(request, 8 * 1024 * 1024)
        if not contents or request.headers.get("x-retro-core") != game["core"] or request.headers.get("x-retro-version") != VERSION:
            raise HTTPException(422, "ステートのコアまたはバージョンが無効です")
        return await run_in_threadpool(store.write_state, game_id, lease(request), slot,
                                       game["core"], VERSION, contents)

    app.mount(f"/emulator/{VERSION}", StaticFiles(directory=emulator, check_dir=False), name="emulator")
    app.mount("/assets", StaticFiles(directory=ROOT / "frontend"), name="assets")
    return app


def allowed_host(host):
    if host in ("localhost", *os.getenv("RETRO_ALLOWED_HOSTS", "").split(",")):
        return bool(host)
    return allowed_address(host)


def allowed_client(host):
    peers = os.getenv("RETRO_VPN_PEERS")
    if peers is not None:
        return host in peers.split(",")
    return allowed_address(host)


def allowed_address(value):
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    return address.is_loopback or any(address.version == network.version and address in network for network in LAN)


def lease(request):
    return request.headers.get("x-retro-lease", "")


def compatible(meta, game):
    return meta["core"] == game["core"] and meta["version"] == VERSION


def check_slot(slot):
    if not 1 <= slot <= 5:
        raise HTTPException(404)


async def limited_body(request, limit):
    contents = bytearray()
    async for chunk in request.stream():
        if len(contents) + len(chunk) > limit:
            raise HTTPException(413, "ファイルが大きすぎます")
        contents.extend(chunk)
    return bytes(contents)


def decode(value, limit):
    result = base64.b64decode(value, validate=True)
    if not result or len(result) > limit:
        raise ValueError("Invalid data size")
    return result


app = make_app()
