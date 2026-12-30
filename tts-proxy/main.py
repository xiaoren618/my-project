import asyncio
import ipaddress
import os
import re
import sys
from urllib.parse import quote, urlparse

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor"))

import aiohttp
import edge_tts
from aiohttp import web

ALLOWED_VOICES = {
    "zh-CN-XiaoxiaoNeural",
    "zh-CN-YunxiNeural",
    "zh-CN-XiaoyiNeural",
    "zh-CN-YunjianNeural",
    "zh-CN-YunyangNeural",
    "zh-CN-liaoning-XiaobeiNeural",
    "zh-CN-shaanxi-XiaoniNeural",
    "zh-HK-HiuGaaiNeural",
    "zh-TW-HsiaoChenNeural",
    "en-US-AriaNeural",
    "en-US-GuyNeural",
    "en-US-JennyNeural",
    "en-GB-SoniaNeural",
    "zh-CN-YunxiaNeural",
    "zh-HK-HiuMaanNeural",
    "zh-HK-WanLungNeural",
    "zh-TW-YunJheNeural",
    "zh-TW-HsiaoYuNeural",
    "en-US-AvaMultilingualNeural",
    "en-US-AndrewMultilingualNeural",
    "en-US-EmmaMultilingualNeural",
    "en-US-BrianMultilingualNeural",
    "en-AU-WilliamMultilingualNeural",
    "en-US-AvaNeural",
    "en-US-AndrewNeural",
    "en-US-EmmaNeural",
    "en-US-BrianNeural",
    "en-US-ChristopherNeural",
    "en-US-EricNeural",
    "en-US-MichelleNeural",
    "en-AU-NatashaNeural",
    "en-GB-RyanNeural",
    "en-GB-LibbyNeural",
}

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Fish-Api-Key",
    "Access-Control-Expose-Headers": "X-Book-Title, X-Book-Author, X-Book-Ext",
}

ZLIB_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}

DOMAIN_RE = re.compile(r"^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$")
MAX_BOOK_BYTES = 50 * 1024 * 1024


def normalize_public_domain(raw: str) -> str:
    val = (raw or "").strip()
    if not val:
        raise ValueError("请输入 Z-Library 镜像域名")
    if "://" in val:
        parsed = urlparse(val)
        host = parsed.hostname or ""
    else:
        host = val.split("/")[0].split(":")[0]
    host = host.strip().lower()
    if not host or not DOMAIN_RE.match(host):
        raise ValueError("域名格式无效，请输入如 z-lib.xx 的域名")
    if host == "localhost" or host.endswith((".local", ".internal", ".localhost")):
        raise ValueError("不支持本地或内网域名")
    is_ip = False
    try:
        ipaddress.ip_address(host)
        is_ip = True
    except ValueError:
        pass
    if is_ip:
        raise ValueError("请使用域名而非 IP 地址")
    return host


def is_safe_public_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
        if parsed.scheme != "https" or not parsed.hostname:
            return False
        host = parsed.hostname.lower()
        if host == "localhost" or host.endswith((".local", ".internal", ".localhost")):
            return False
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                return False
        except ValueError:
            pass
        return True
    except Exception:
        return False


VOICE_PRESETS = {
    "zh-CN-XiaoxiaoNeural#story": ("zh-CN-XiaoxiaoNeural", "-4Hz", 0.94),
    "zh-CN-XiaoxiaoNeural#sweet": ("zh-CN-XiaoxiaoNeural", "+14Hz", 1.04),
    "zh-CN-YunxiNeural#deep": ("zh-CN-YunxiNeural", "-12Hz", 0.94),
    "zh-CN-YunxiNeural#bright": ("zh-CN-YunxiNeural", "+8Hz", 1.03),
    "zh-CN-YunjianNeural#epic": ("zh-CN-YunjianNeural", "-10Hz", 0.92),
    "zh-CN-XiaoyiNeural#radio": ("zh-CN-XiaoyiNeural", "-6Hz", 0.95),
    "zh-CN-YunyangNeural#news": ("zh-CN-YunyangNeural", "+0Hz", 1.06),
    "zh-CN-YunxiaNeural#youth": ("zh-CN-YunxiaNeural", "+10Hz", 1.02),
}


def speed_to_rate_str(speed: float, offset: float = 1.0) -> str:
    try:
        s = max(0.5, min(3.0, float(speed) * offset))
    except (TypeError, ValueError):
        s = 1.0
    pct = round((s - 1.0) * 100)
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


async def handle_options(request):
    return web.Response(status=204, headers=CORS_HEADERS)


async def handle_health(request):
    return web.json_response({"ok": True, "service": "moyun-tts-proxy"}, headers=CORS_HEADERS)


EN_MALE_VOICES = {
    "en-US-GuyNeural",
    "en-US-AndrewNeural",
    "en-US-BrianNeural",
    "en-US-ChristopherNeural",
    "en-US-EricNeural",
    "en-GB-RyanNeural",
}


async def _collect_edge_audio(text: str, voice: str, rate_str: str, pitch: str) -> bytes:
    communicate = edge_tts.Communicate(text, voice, rate=rate_str, pitch=pitch)
    audio_chunks = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio_chunks.extend(chunk["data"])
    return bytes(audio_chunks)


async def synthesize_edge_tts(text: str, voice: str, rate_str: str, pitch: str) -> bytes:
    last_exc = None
    for attempt in range(2):
        try:
            data = await asyncio.wait_for(
                _collect_edge_audio(text, voice, rate_str, pitch),
                timeout=15,
            )
            if data:
                return data
        except Exception as exc:
            last_exc = exc
        await asyncio.sleep(0.25 * (attempt + 1))
    if last_exc:
        raise last_exc
    return b""


async def synthesize_fish_tts(text: str, reference_id: str, speed: float, api_key: str) -> tuple[bytes, int, str]:
    try:
        spd = max(0.5, min(2.0, float(speed)))
    except (TypeError, ValueError):
        spd = 1.0

    model = os.environ.get("FISH_MODEL", "s3-pro-free")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "model": model,
    }
    payload = {
        "text": text,
        "reference_id": reference_id,
        "format": "mp3",
        "prosody": {"speed": spd},
    }
    timeout = aiohttp.ClientTimeout(total=25)
    async with aiohttp.ClientSession() as session:
        async with session.post("https://api.fish.audio/v1/tts", json=payload, headers=headers, timeout=timeout) as resp:
            if resp.status != 200:
                err_text = await resp.text()
                return b"", resp.status, err_text[:300]
            data = await resp.read()
            return data, 200, ""


async def handle_speech(request):
    data = {}
    if request.method == "POST":
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "Invalid JSON"}, status=400, headers=CORS_HEADERS)
        text = (data.get("input") or data.get("text") or "").strip()
        voice = (data.get("voice") or "zh-CN-XiaoxiaoNeural").strip()
        speed = data.get("speed", 1.0)
    else:
        text = (request.query.get("text") or "").strip()
        voice = (request.query.get("voice") or "zh-CN-XiaoxiaoNeural").strip()
        speed = request.query.get("speed", 1.0)

    if not text:
        return web.json_response({"error": "Missing text"}, status=400, headers=CORS_HEADERS)
    if len(text) > 2000:
        text = text[:2000]

    # Fish Audio synthesis path
    if voice.startswith("fish:"):
        ref_id = voice[5:].strip()
        if not re.fullmatch(r"[a-zA-Z0-9_-]{8,64}", ref_id):
            return web.json_response({"error": "Invalid Fish Audio reference_id"}, status=400, headers=CORS_HEADERS)
        fish_key = (
            request.headers.get("X-Fish-Api-Key")
            or data.get("fish_api_key")
            or os.environ.get("FISH_API_KEY")
            or ""
        ).strip()
        if not fish_key:
            return web.json_response(
                {"error": "missing_fish_key", "message": "使用 Fish Audio 音色需要配置 API Key"},
                status=401,
                headers=CORS_HEADERS,
            )
        audio_bytes, status, err_msg = await synthesize_fish_tts(text, ref_id, speed, fish_key)
        if status != 200 or not audio_bytes:
            return web.json_response(
                {"error": f"Fish Audio 合成失败 (HTTP {status})", "detail": err_msg},
                status=502 if status >= 500 else status,
                headers=CORS_HEADERS,
            )
        return web.Response(
            body=audio_bytes,
            headers={
                **CORS_HEADERS,
                "Content-Type": "audio/mpeg",
                "Cache-Control": "public, max-age=86400",
            },
        )

    pitch = "+0Hz"
    rate_offset = 1.0
    if voice in VOICE_PRESETS:
        voice, pitch, rate_offset = VOICE_PRESETS[voice]
    elif voice not in ALLOWED_VOICES:
        voice = "zh-CN-XiaoxiaoNeural"

    has_cjk = bool(re.search(r"[\u4e00-\u9fff]", text))
    if has_cjk and voice.startswith("en-") and "Multilingual" not in voice:
        voice = "en-US-AndrewMultilingualNeural" if voice in EN_MALE_VOICES else "en-US-AvaMultilingualNeural"

    rate_str = speed_to_rate_str(speed, rate_offset)
    audio_bytes = b""
    try:
        audio_bytes = await synthesize_edge_tts(text, voice, rate_str, pitch)
    except Exception:
        fallback_voice = "zh-CN-XiaoxiaoNeural" if has_cjk else "en-US-AvaMultilingualNeural"
        if voice != fallback_voice:
            try:
                audio_bytes = await synthesize_edge_tts(text, fallback_voice, rate_str, "+0Hz")
            except Exception:
                audio_bytes = b""

    if not audio_bytes:
        return web.json_response({"error": "Synthesis returned empty audio"}, status=502, headers=CORS_HEADERS)

    headers = {
        **CORS_HEADERS,
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=86400",
    }
    return web.Response(body=audio_bytes, headers=headers)


async def zlib_fetch_json(session, method, url, data=None, cookies=None):
    timeout = aiohttp.ClientTimeout(total=20)
    async with session.request(
        method, url, data=data, cookies=cookies, headers=ZLIB_HEADERS, timeout=timeout
    ) as resp:
        raw_text = await resp.text()
        try:
            payload = await resp.json(content_type=None)
        except Exception:
            return None, resp.status, raw_text[:200]
        return payload, resp.status, None


async def handle_zlib_login(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "Invalid JSON"}, status=400, headers=CORS_HEADERS)

    try:
        domain = normalize_public_domain(body.get("domain", ""))
    except ValueError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400, headers=CORS_HEADERS)

    email = (body.get("email") or "").strip()
    password = body.get("password") or ""
    remix_userid = str(body.get("remix_userid") or "").strip()
    remix_userkey = (body.get("remix_userkey") or "").strip()

    async with aiohttp.ClientSession() as session:
        try:
            if email and password:
                payload, status, raw = await zlib_fetch_json(
                    session,
                    "POST",
                    f"https://{domain}/eapi/user/login",
                    data={"email": email, "password": password},
                    cookies={"siteLanguageV2": "zh"},
                )
            elif remix_userid and remix_userkey:
                payload, status, raw = await zlib_fetch_json(
                    session,
                    "GET",
                    f"https://{domain}/eapi/user/profile",
                    cookies={
                        "siteLanguageV2": "zh",
                        "remix_userid": remix_userid,
                        "remix_userkey": remix_userkey,
                    },
                )
            else:
                return web.json_response(
                    {"ok": False, "error": "请输入邮箱和密码，或提供 remix_userid 与 remix_userkey"},
                    status=400,
                    headers=CORS_HEADERS,
                )
        except Exception as exc:
            return web.json_response(
                {"ok": False, "error": f"连接镜像站失败：{exc}"},
                status=502,
                headers=CORS_HEADERS,
            )

    if payload is None:
        return web.json_response(
            {
                "ok": False,
                "blocked": True,
                "error": f"该镜像站返回了安全验证或非 API 响应 (HTTP {status})，无法代理登录。请更换镜像域名，或点下方按钮在网页中下载后再导入。",
            },
            status=502,
            headers=CORS_HEADERS,
        )

    if not payload.get("success") or not payload.get("user"):
        return web.json_response(
            {"ok": False, "error": payload.get("error") or "账号或密码错误，或该域名不支持接口登录"},
            status=401,
            headers=CORS_HEADERS,
        )

    u = payload["user"]
    return web.json_response(
        {
            "ok": True,
            "domain": domain,
            "user": {
                "id": str(u.get("id") or remix_userid),
                "email": u.get("email") or email,
                "name": u.get("name") or "",
                "remix_userkey": u.get("remix_userkey") or remix_userkey,
                "downloads_limit": u.get("downloads_limit"),
                "downloads_today": u.get("downloads_today"),
            },
        },
        headers=CORS_HEADERS,
    )


async def handle_zlib_search(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "Invalid JSON"}, status=400, headers=CORS_HEADERS)

    try:
        domain = normalize_public_domain(body.get("domain", ""))
    except ValueError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400, headers=CORS_HEADERS)

    remix_userid = str(body.get("remix_userid") or "").strip()
    remix_userkey = (body.get("remix_userkey") or "").strip()
    query = (body.get("query") or "").strip()
    page = int(body.get("page") or 1)
    if not remix_userid or not remix_userkey:
        return web.json_response({"ok": False, "error": "请先登录 Z-Library 账号"}, status=401, headers=CORS_HEADERS)
    if not query:
        return web.json_response({"ok": False, "error": "请输入要搜索的书名或作者"}, status=400, headers=CORS_HEADERS)

    cookies = {
        "siteLanguageV2": "zh",
        "remix_userid": remix_userid,
        "remix_userkey": remix_userkey,
    }
    form = aiohttp.FormData()
    form.add_field("message", query)
    form.add_field("extensions[]", "epub")
    form.add_field("extensions[]", "txt")
    form.add_field("limit", "15")
    form.add_field("page", str(max(1, page)))

    async with aiohttp.ClientSession() as session:
        try:
            payload, status, _ = await zlib_fetch_json(
                session,
                "POST",
                f"https://{domain}/eapi/book/search",
                data=form,
                cookies=cookies,
            )
        except Exception as exc:
            return web.json_response({"ok": False, "error": f"搜索失败：{exc}"}, status=502, headers=CORS_HEADERS)

    if payload is None:
        return web.json_response(
            {"ok": False, "blocked": True, "error": f"镜像站返回安全验证 (HTTP {status})，请更换域名或网页下载"},
            status=502,
            headers=CORS_HEADERS,
        )

    if not payload.get("success"):
        return web.json_response(
            {"ok": False, "error": payload.get("error") or "搜索失败，请重新登录"},
            status=400,
            headers=CORS_HEADERS,
        )

    books = []
    for b in payload.get("books") or []:
        books.append(
            {
                "id": b.get("id"),
                "hash": b.get("hash"),
                "title": b.get("title") or "未命名",
                "author": b.get("author") or "",
                "extension": (b.get("extension") or "").lower(),
                "filesizeString": b.get("filesizeString") or "",
                "year": b.get("year") or "",
                "language": b.get("language") or "",
            }
        )
    return web.json_response({"ok": True, "books": books}, headers=CORS_HEADERS)


async def handle_zlib_download(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "Invalid JSON"}, status=400, headers=CORS_HEADERS)

    try:
        domain = normalize_public_domain(body.get("domain", ""))
    except ValueError as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400, headers=CORS_HEADERS)

    remix_userid = str(body.get("remix_userid") or "").strip()
    remix_userkey = (body.get("remix_userkey") or "").strip()
    book_id = str(body.get("id") or "").strip()
    book_hash = str(body.get("hash") or "").strip()

    if not remix_userid or not remix_userkey:
        return web.json_response({"ok": False, "error": "请先登录 Z-Library 账号"}, status=401, headers=CORS_HEADERS)
    if not book_id or not book_hash or not re.match(r"^[a-zA-Z0-9_-]+$", book_id) or not re.match(r"^[a-zA-Z0-9_-]+$", book_hash):
        return web.json_response({"ok": False, "error": "书籍参数无效"}, status=400, headers=CORS_HEADERS)

    cookies = {
        "siteLanguageV2": "zh",
        "remix_userid": remix_userid,
        "remix_userkey": remix_userkey,
    }
    async with aiohttp.ClientSession() as session:
        try:
            payload, status, _ = await zlib_fetch_json(
                session,
                "GET",
                f"https://{domain}/eapi/book/{book_id}/{book_hash}/file",
                cookies=cookies,
            )
        except Exception as exc:
            return web.json_response({"ok": False, "error": f"获取下载链接失败：{exc}"}, status=502, headers=CORS_HEADERS)

        if payload is None:
            return web.json_response(
                {"ok": False, "blocked": True, "error": f"镜像站返回安全验证 (HTTP {status})，请在网页端下载后导入"},
                status=502,
                headers=CORS_HEADERS,
            )
        if not payload.get("success") or not payload.get("file"):
            return web.json_response(
                {"ok": False, "error": payload.get("error") or "无法获取下载链接（可能已达今日下载上限）"},
                status=400,
                headers=CORS_HEADERS,
            )

        file_meta = payload["file"]
        ddl = file_meta.get("downloadLink") or ""
        ext = (file_meta.get("extension") or "").lower()
        if not ddl or not is_safe_public_url(ddl):
            return web.json_response({"ok": False, "error": "下载链接无效"}, status=502, headers=CORS_HEADERS)

        try:
            timeout = aiohttp.ClientTimeout(total=60)
            async with session.get(ddl, headers=ZLIB_HEADERS, cookies=cookies, timeout=timeout) as dl_resp:
                if dl_resp.status != 200:
                    return web.json_response(
                        {"ok": False, "error": f"文件下载失败 (HTTP {dl_resp.status})"},
                        status=502,
                        headers=CORS_HEADERS,
                    )
                buf = bytearray()
                async for chunk in dl_resp.content.iter_chunked(65536):
                    buf.extend(chunk)
                    if len(buf) > MAX_BOOK_BYTES:
                        return web.json_response(
                            {"ok": False, "error": "文件超过 50MB 限制，请在网页端下载后导入"},
                            status=413,
                            headers=CORS_HEADERS,
                        )
        except Exception as exc:
            return web.json_response({"ok": False, "error": f"下载书籍超时或失败：{exc}"}, status=502, headers=CORS_HEADERS)

    title = (file_meta.get("description") or "Z-Library 书籍").strip()
    author = (file_meta.get("author") or "").strip()
    headers = {
        **CORS_HEADERS,
        "Content-Type": "application/epub+zip" if ext == "epub" else "text/plain; charset=utf-8",
        "X-Book-Title": quote(title),
        "X-Book-Author": quote(author),
        "X-Book-Ext": ext or "epub",
    }
    return web.Response(body=bytes(buf), headers=headers)


def create_app():
    app = web.Application()
    app.router.add_route("OPTIONS", "/{tail:.*}", handle_options)
    app.router.add_get("/", handle_health)
    app.router.add_get("/health", handle_health)
    app.router.add_get("/tts", handle_speech)
    app.router.add_post("/v1/audio/speech", handle_speech)
    app.router.add_post("/zlib/login", handle_zlib_login)
    app.router.add_post("/zlib/search", handle_zlib_search)
    app.router.add_post("/zlib/download", handle_zlib_download)
    return app


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))
    web.run_app(create_app(), host="0.0.0.0", port=port)
