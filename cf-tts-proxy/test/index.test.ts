import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";
import { assembleGeminiAudio } from "../src/index";

interface HealthResponse {
	ok: boolean;
	service: string;
	fishConfigured: boolean;
	geminiConfigured: boolean;
	tokenRequired: boolean;
}

it("returns health status without leaking secrets", async () => {
	const response = await exports.default.fetch("https://example.com/health");
	expect(response.status).toBe(200);
	const body = await response.json<HealthResponse>();
	expect(body.ok).toBe(true);
	expect(body.service).toBe("moyun-tts-cf-proxy");
	expect(typeof body.fishConfigured).toBe("boolean");
	expect(typeof body.geminiConfigured).toBe("boolean");
	expect(typeof body.tokenRequired).toBe("boolean");
});

it("enforces Origin allowlist and CORS preflight cleanly", async () => {
	const allowed = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "OPTIONS",
		headers: { Origin: "https://xiaoren618.github.io" },
	});
	expect(allowed.status).toBe(204);
	expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("https://xiaoren618.github.io");
	expect(allowed.headers.get("Access-Control-Expose-Headers")).toContain("X-TTS-Client-Speed");
	expect(allowed.headers.get("Access-Control-Expose-Headers")).toContain("X-Fish-Model");

	const nullOrigin = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "OPTIONS",
		headers: { Origin: "null" },
	});
	expect(nullOrigin.status).toBe(204);
	expect(nullOrigin.headers.get("Access-Control-Allow-Origin")).toBe("null");

	const denied = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "POST",
		headers: {
			Origin: "https://evil.example",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({ input: "测试", voice: "gemini:Kore" }),
	});
	expect(denied.status).toBe(403);
});

it("validates voice prefix, invalid refId, and missing keys cleanly", async () => {
	const badVoice = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ input: "测试", voice: "unknown:voice" }),
	});
	expect(badVoice.status).toBe(400);

	const badFishRef = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ input: "测试", voice: "fish:bad!" }),
	});
	expect(badFishRef.status).toBe(400);

	const missingFish = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			input: "测试",
			voice: "fish:7f92f8afb8ec43bf81429cc1c9199cb1",
			fish_model: "s2.1-pro-free",
			speed: 1.5,
		}),
	});
	expect(missingFish.status).toBe(401);

	const missingGemini = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ input: "测试", voice: "gemini:Kore" }),
	});
	expect(missingGemini.status).toBe(401);
});

it("blocks SSRF and unsafe methods on /v1/webdav", async () => {
	const httpTarget = await exports.default.fetch("https://example.com/v1/webdav", {
		method: "POST",
		headers: {
			"X-WebDAV-Target": "http://dav.example.com/backup.json",
			"X-WebDAV-Method": "GET",
		},
	});
	expect(httpTarget.status).toBe(400);

	const localTarget = await exports.default.fetch("https://example.com/v1/webdav", {
		method: "POST",
		headers: {
			"X-WebDAV-Target": "https://127.0.0.1/secret",
			"X-WebDAV-Method": "GET",
		},
	});
	expect(localTarget.status).toBe(403);

	const privateTarget = await exports.default.fetch("https://example.com/v1/webdav", {
		method: "POST",
		headers: {
			"X-WebDAV-Target": "https://192.168.1.10/dav/backup.json",
			"X-WebDAV-Method": "PUT",
		},
	});
	expect(privateTarget.status).toBe(403);

	const badMethod = await exports.default.fetch("https://example.com/v1/webdav", {
		method: "POST",
		headers: {
			"X-WebDAV-Target": "https://dav.example.com/backup.json",
			"X-WebDAV-Method": "DELETE",
		},
	});
	expect(badMethod.status).toBe(400);
});

it("validates /v1/ai/assist mode and missing Gemini key", async () => {
	const badMode = await exports.default.fetch("https://example.com/v1/ai/assist", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ mode: "unknown", text: "你好" }),
	});
	expect(badMode.status).toBe(400);

	const missingKey = await exports.default.fetch("https://example.com/v1/ai/assist", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ mode: "summary", text: "道可道，非常道。" }),
	});
	expect(missingKey.status).toBe(401);
});

function bytesToBase64(bytes: Uint8Array): string {
	let bin = "";
	for (let i = 0; i < bytes.length; i++) {
		bin += String.fromCharCode(bytes[i]);
	}
	return btoa(bin);
}

function buildTestWav(pcmLength: number, sampleRate = 24_000): Uint8Array {
	const out = new Uint8Array(44 + pcmLength);
	const view = new DataView(out.buffer);
	const writeStr = (pos: number, value: string) => {
		for (let i = 0; i < value.length; i++) {
			out[pos + i] = value.charCodeAt(i);
		}
	};
	writeStr(0, "RIFF");
	view.setUint32(4, 36 + pcmLength, true);
	writeStr(8, "WAVE");
	writeStr(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeStr(36, "data");
	view.setUint32(40, pcmLength, true);
	out.fill(0x22, 44);
	return out;
}

it("maps /v1/ai/assist 400 location and invalid-key errors to clear Chinese messages", async () => {
	const originalFetch = globalThis.fetch;
	try {
		globalThis.fetch = async () =>
			new Response(
				JSON.stringify({
					error: {
						code: 400,
						message: "User location is not supported for the API use.",
					},
				}),
				{ status: 400, headers: { "Content-Type": "application/json" } },
			);

		const geoResp = await exports.default.fetch("https://example.com/v1/ai/assist", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Gemini-Api-Key": "test-key",
			},
			body: JSON.stringify({ mode: "summary", text: "道可道，非常道。" }),
		});
		expect(geoResp.status).toBe(400);
		const geoBody = await geoResp.json<{ error: string }>();
		expect(geoBody.error).toContain("地区受限");

		globalThis.fetch = async () =>
			new Response(
				JSON.stringify({
					error: {
						code: 400,
						message: "API key not valid. Please pass a valid API key.",
						details: [{ reason: "API_KEY_INVALID" }],
					},
				}),
				{ status: 400, headers: { "Content-Type": "application/json" } },
			);

		const keyResp = await exports.default.fetch("https://example.com/v1/ai/assist", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Gemini-Api-Key": "bad-key",
			},
			body: JSON.stringify({ mode: "recap", text: "道可道，非常道。" }),
		});
		expect(keyResp.status).toBe(400);
		const keyBody = await keyResp.json<{ error: string }>();
		expect(keyBody.error).toContain("Gemini API Key 无效");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

it("allows moyun://app origin and assembles PCM/multi-WAV Gemini audio chunks", async () => {
	const iosOrigin = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "OPTIONS",
		headers: { Origin: "moyun://app" },
	});
	expect(iosOrigin.status).toBe(204);
	expect(iosOrigin.headers.get("Access-Control-Allow-Origin")).toBe("moyun://app");

	const rawPcm = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
	const wrapped = assembleGeminiAudio([
		{ data: bytesToBase64(rawPcm), mimeType: "audio/L16;rate=24000" },
	]);
	expect(wrapped.contentType).toBe("audio/wav");
	expect(wrapped.bytes.length).toBe(44 + rawPcm.length);
	expect(String.fromCharCode(...wrapped.bytes.slice(0, 4))).toBe("RIFF");
	const wavView = new DataView(wrapped.bytes.buffer);
	expect(wavView.getUint32(24, true)).toBe(24_000);

	const wav1 = buildTestWav(16, 24_000);
	const wav2 = buildTestWav(24, 24_000);
	const merged = assembleGeminiAudio([
		{ data: bytesToBase64(wav1), mimeType: "audio/wav" },
		{ data: bytesToBase64(wav2), mimeType: "audio/wav" },
	]);
	expect(merged.contentType).toBe("audio/wav");
	expect(merged.bytes.length).toBe(44 + 16 + 24);
	const mergedView = new DataView(merged.bytes.buffer);
	expect(mergedView.getUint32(40, true)).toBe(40);
});
