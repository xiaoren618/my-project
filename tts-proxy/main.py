import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor"))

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
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
}


def speed_to_rate_str(speed: float) -> str:
    try:
        s = max(0.5, min(2.0, float(speed)))
    except (TypeError, ValueError):
        s = 1.0
    pct = round((s - 1.0) * 100)
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


async def handle_options(request):
    return web.Response(status=204, headers=CORS_HEADERS)


async def handle_health(request):
    return web.json_response({"ok": True, "service": "moyun-tts-proxy"}, headers=CORS_HEADERS)


async def handle_speech(request):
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
    if voice not in ALLOWED_VOICES:
        voice = "zh-CN-XiaoxiaoNeural"

    rate_str = speed_to_rate_str(speed)
    communicate = edge_tts.Communicate(text, voice, rate=rate_str)

    audio_chunks = bytearray()
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            audio_chunks.extend(chunk["data"])

    if not audio_chunks:
        return web.json_response({"error": "Synthesis returned empty audio"}, status=502, headers=CORS_HEADERS)

    headers = {
        **CORS_HEADERS,
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=86400",
    }
    return web.Response(body=bytes(audio_chunks), headers=headers)


def create_app():
    app = web.Application()
    app.router.add_route("OPTIONS", "/{tail:.*}", handle_options)
    app.router.add_get("/", handle_health)
    app.router.add_get("/health", handle_health)
    app.router.add_get("/tts", handle_speech)
    app.router.add_post("/v1/audio/speech", handle_speech)
    return app


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))
    web.run_app(create_app(), host="0.0.0.0", port=port)
