import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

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
