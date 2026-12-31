import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

interface HealthResponse {
	ok: boolean;
	service: string;
	fishConfigured: boolean;
	geminiConfigured: boolean;
}

it("returns health status without leaking secrets", async () => {
	const response = await exports.default.fetch("https://example.com/health");
	expect(response.status).toBe(200);
	const body = await response.json<HealthResponse>();
	expect(body.ok).toBe(true);
	expect(body.service).toBe("moyun-tts-cf-proxy");
	expect(typeof body.fishConfigured).toBe("boolean");
	expect(typeof body.geminiConfigured).toBe("boolean");
});

it("handles CORS preflight cleanly", async () => {
	const response = await exports.default.fetch("https://example.com/v1/audio/speech", {
		method: "OPTIONS",
	});
	expect(response.status).toBe(204);
	expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
	expect(response.headers.get("Access-Control-Expose-Headers")).toContain("X-TTS-Client-Speed");
	expect(response.headers.get("Access-Control-Expose-Headers")).toContain("X-Fish-Model");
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
