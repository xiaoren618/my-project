import { env } from "cloudflare:workers";

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Authorization, X-Fish-Api-Key, X-Gemini-Api-Key",
};

const GEMINI_PREBUILT_VOICES = new Set([
	"Zephyr",
	"Puck",
	"Charon",
	"Kore",
	"Fenrir",
	"Leda",
	"Orus",
	"Aoede",
	"Callirrhoe",
	"Autonoe",
	"Enceladus",
	"Iapetus",
	"Umbriel",
	"Algieba",
	"Despina",
	"Erinome",
	"Algenib",
	"Rasalgethi",
	"Laomedeia",
	"Achernar",
	"Alnilam",
	"Schedar",
	"Gacrux",
	"Pulcherrima",
	"Achird",
	"Zubenelgenubi",
	"Vindemiatrix",
	"Sadachbia",
	"Sadaltager",
	"Sulafat",
]);

interface SpeechPayload {
	input?: string;
	text?: string;
	voice?: string;
	speed?: number | string;
	fish_api_key?: string;
	gemini_api_key?: string;
}

interface GeminiStepContent {
	type?: string;
	data?: string;
	mime_type?: string;
}

interface GeminiInteractionResponse {
	steps?: Array<{
		type?: string;
		content?: Array<GeminiStepContent>;
	}>;
	error?: {
		message?: string;
	};
}

type JsonBody =
	| { error: string; message?: string; detail?: string }
	| { ok: boolean; service: string; fishConfigured: boolean; geminiConfigured: boolean };

function jsonResponse(body: JsonBody, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			...CORS_HEADERS,
			"Content-Type": "application/json; charset=utf-8",
		},
	});
}

function clampSpeed(raw: number | string | undefined): number {
	const parsed = typeof raw === "number" ? raw : Number(raw ?? 1);
	if (!Number.isFinite(parsed)) {
		return 1.0;
	}
	return Math.max(0.5, Math.min(2.0, parsed));
}

function speedToGeminiStyle(speed: number): string {
	if (speed <= 0.75) {
		return "warm, clear, slow and deliberate audiobook narration";
	}
	if (speed >= 1.6) {
		return "clear, brisk and energetic fast-paced audiobook narration";
	}
	if (speed >= 1.25) {
		return "clear, smooth and slightly brisk audiobook narration";
	}
	return "warm, natural and steady audiobook narration";
}

function base64ToUint8Array(b64: string): Uint8Array {
	const bin = atob(b64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) {
		bytes[i] = bin.charCodeAt(i);
	}
	return bytes;
}

async function handleFishSpeech(
	text: string,
	refId: string,
	speed: number,
	request: Request,
	body: SpeechPayload,
): Promise<Response> {
	if (!/^[a-zA-Z0-9_-]{8,64}$/.test(refId)) {
		return jsonResponse({ error: "Invalid Fish Audio reference_id" }, 400);
	}
	const apiKey = (
		request.headers.get("X-Fish-Api-Key") ||
		body.fish_api_key ||
		env.FISH_API_KEY ||
		""
	).trim();
	if (!apiKey) {
		return jsonResponse(
			{ error: "missing_fish_key", message: "使用 Fish Audio 音色需要配置 API Key" },
			401,
		);
	}

	const payload = JSON.stringify({
		text,
		reference_id: refId,
		format: "mp3",
		prosody: { speed },
	});

	let lastStatus = 502;
	let lastDetail = "";
	for (let attempt = 0; attempt < 2; attempt++) {
		const upstream = await fetch("https://api.fish.audio/v1/tts", {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
				model: env.FISH_MODEL || "s3-pro-free",
			},
			body: payload,
		});
		if (upstream.ok && upstream.body) {
			return new Response(upstream.body, {
				status: 200,
				headers: {
					...CORS_HEADERS,
					"Content-Type": "audio/mpeg",
					"Cache-Control": "public, max-age=86400",
				},
			});
		}
		lastStatus = upstream.status;
		lastDetail = (await upstream.text()).slice(0, 300);
		if (lastStatus < 500) {
			break;
		}
	}

	console.error(JSON.stringify({ message: "fish tts failed", status: lastStatus, refId }));
	return jsonResponse(
		{
			error: `Fish Audio 合成失败 (HTTP ${lastStatus})`,
			detail: lastDetail,
		},
		lastStatus >= 500 ? 502 : lastStatus,
	);
}

async function handleGeminiSpeech(
	text: string,
	voiceName: string,
	speed: number,
	request: Request,
	body: SpeechPayload,
): Promise<Response> {
	if (!GEMINI_PREBUILT_VOICES.has(voiceName)) {
		return jsonResponse({ error: "Unsupported Gemini voice" }, 400);
	}
	const apiKey = (
		request.headers.get("X-Gemini-Api-Key") ||
		body.gemini_api_key ||
		env.GEMINI_API_KEY ||
		""
	).trim();
	if (!apiKey) {
		return jsonResponse(
			{ error: "missing_gemini_key", message: "使用 Gemini 音色需要配置 Gemini API Key" },
			401,
		);
	}

	const model = env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts";
	const upstreamPayload = JSON.stringify({
		model,
		input: [
			{
				type: "user_input",
				content: [
					{
						type: "text",
						text,
						annotations: [
							{
								type: "speech_metadata",
								style: speedToGeminiStyle(speed),
							},
						],
					},
				],
			},
		],
		response_format: { type: "audio" },
		generation_config: {
			speech_config: [{ voice: voiceName }],
		},
	});

	let upstream: Response | null = null;
	for (let attempt = 0; attempt < 2; attempt++) {
		upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
			method: "POST",
			headers: {
				"x-goog-api-key": apiKey,
				"Content-Type": "application/json",
			},
			body: upstreamPayload,
		});
		if (upstream.ok || upstream.status < 500) {
			break;
		}
	}

	if (!upstream || !upstream.ok) {
		const status = upstream?.status ?? 502;
		const detail = upstream ? (await upstream.text()).slice(0, 300) : "Upstream failed";
		console.error(JSON.stringify({ message: "gemini tts failed", status, voiceName }));
		return jsonResponse(
			{
				error:
					status === 429
						? "Gemini TTS 请求过于频繁，请稍后重试"
						: `Gemini TTS 合成失败 (HTTP ${status})`,
				detail,
			},
			status >= 500 ? 502 : status,
		);
	}

	const result = await upstream.json<GeminiInteractionResponse>();
	let audioB64 = "";
	let mimeType = "audio/wav";
	for (const step of result.steps ?? []) {
		if (step.type !== "model_output") {
			continue;
		}
		for (const item of step.content ?? []) {
			if (item.type === "audio" && item.data) {
				audioB64 = item.data;
				if (item.mime_type) {
					mimeType = item.mime_type;
				}
			}
		}
	}

	if (!audioB64) {
		return jsonResponse({ error: "Gemini TTS returned empty audio" }, 502);
	}

	return new Response(base64ToUint8Array(audioB64), {
		status: 200,
		headers: {
			...CORS_HEADERS,
			"Content-Type": mimeType,
			"Cache-Control": "public, max-age=86400",
		},
	});
}

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS_HEADERS });
		}

		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
			return jsonResponse({
				ok: true,
				service: "moyun-tts-cf-proxy",
				fishConfigured: Boolean(env.FISH_API_KEY),
				geminiConfigured: Boolean(env.GEMINI_API_KEY),
			});
		}

		if (request.method === "POST" && url.pathname === "/v1/audio/speech") {
			let body: SpeechPayload;
			try {
				body = await request.json<SpeechPayload>();
			} catch {
				return jsonResponse({ error: "Invalid JSON" }, 400);
			}

			const rawText = (body.input || body.text || "").trim();
			if (!rawText) {
				return jsonResponse({ error: "Missing text" }, 400);
			}
			const text = rawText.length > 2000 ? rawText.slice(0, 2000) : rawText;
			const voice = (body.voice || "").trim();
			const speed = clampSpeed(body.speed);

			if (voice.startsWith("fish:")) {
				return handleFishSpeech(text, voice.slice(5).trim(), speed, request, body);
			}
			if (voice.startsWith("gemini:")) {
				return handleGeminiSpeech(text, voice.slice(7).trim(), speed, request, body);
			}

			return jsonResponse({ error: "Unsupported voice prefix; expected fish: or gemini:" }, 400);
		}

		return jsonResponse({ error: "Not Found" }, 404);
	},
} satisfies ExportedHandler;
