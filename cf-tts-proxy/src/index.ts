import { env } from "cloudflare:workers";

const DEFAULT_ALLOWED_ORIGINS = [
	"https://xiaoren618.github.io",
	"https://moyun-audio.sy169856982.workers.dev",
	"https://localhost",
	"capacitor://localhost",
	"moyun://app",
];

const ALLOWED_FISH_FREE_MODELS = new Set(["s3-pro-free", "s2.1-pro-free"]);
const ALLOWED_WEBDAV_METHODS = new Set(["GET", "PUT", "PROPFIND", "MKCOL", "HEAD"]);
const FISH_UPSTREAM_TIMEOUT_MS = 45_000;
const GEMINI_TTS_TIMEOUT_MS = 25_000;
const AI_UPSTREAM_TIMEOUT_MS = 20_000;
const MAX_TTS_CHARS = 1200;
const MAX_WEBDAV_BYTES = 15 * 1024 * 1024;
const RATE_WINDOW_MS = 60_000;
const TTS_RATE_LIMIT = 35;
const AI_RATE_LIMIT = 15;
const WEBDAV_RATE_LIMIT = 40;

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
	fish_model?: string;
	fish_api_key?: string;
	gemini_api_key?: string;
}

interface AiAssistPayload {
	mode?: "summary" | "recap" | "define";
	text?: string;
	context?: string;
	bookTitle?: string;
	chapterTitle?: string;
	gemini_api_key?: string;
}

interface FishTtsRequestPayload {
	text: string;
	reference_id: string;
	format: "mp3";
	mp3_bitrate: 128;
	prosody?: { speed: number };
}

interface GeminiStepContent {
	type?: string;
	text?: string;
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
	| { error: string; code?: string; message?: string; detail?: string }
	| {
			ok: boolean;
			service: string;
			fishConfigured: boolean;
			geminiConfigured: boolean;
			tokenRequired: boolean;
	  }
	| { ok: boolean; result: string; model: string };

const rateBuckets = new Map<string, Array<number>>();

function getAllowedOriginList(): Array<string> {
	const raw = env.ALLOWED_ORIGINS || "";
	const parsed = raw
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
	return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}

function isOriginAllowed(origin: string | null): boolean {
	if (!origin || origin === "null") {
		return true;
	}
	if (getAllowedOriginList().includes(origin)) {
		return true;
	}
	try {
		const parsed = new URL(origin);
		if (
			parsed.protocol === "http:" &&
			(parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
		) {
			return true;
		}
		if (
			parsed.protocol === "https:" &&
			(parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
		) {
			return true;
		}
	} catch {
		return false;
	}
	return false;
}

function buildCorsHeaders(request: Request): Record<string, string> {
	const origin = request.headers.get("Origin");
	const allowedOrigin =
		origin !== null && isOriginAllowed(origin) ? origin : getAllowedOriginList()[0];
	return {
		"Access-Control-Allow-Origin": allowedOrigin,
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers":
			"Content-Type, Authorization, X-Fish-Api-Key, X-Gemini-Api-Key, X-App-Token, X-WebDAV-Target, X-WebDAV-Method, Depth",
		"Access-Control-Expose-Headers": "X-TTS-Client-Speed, X-Fish-Model, Retry-After",
		Vary: "Origin",
	};
}

function jsonResponse(
	body: JsonBody,
	corsHeaders: Record<string, string>,
	status = 200,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			...corsHeaders,
			"Content-Type": "application/json; charset=utf-8",
			...extraHeaders,
		},
	});
}

function getConfiguredAppToken(): string {
	return (env.APP_ACCESS_TOKEN || "").trim();
}

function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) {
		return false;
	}
	let diff = 0;
	for (let i = 0; i < a.length; i++) {
		diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return diff === 0;
}

function checkAppToken(request: Request): boolean {
	const requiredToken = getConfiguredAppToken();
	if (!requiredToken) {
		return true;
	}
	const provided = (request.headers.get("X-App-Token") || "").trim();
	if (!provided) {
		return false;
	}
	return timingSafeEqual(provided, requiredToken);
}

function checkRateLimit(
	request: Request,
	bucketName: string,
	limit: number,
): { allowed: boolean; retryAfterSec: number } {
	const ip = request.headers.get("CF-Connecting-IP") || "local";
	const key = `${bucketName}:${ip}`;
	const now = Date.now();
	const windowStart = now - RATE_WINDOW_MS;
	const existing = (rateBuckets.get(key) || []).filter((ts) => ts > windowStart);

	if (existing.length >= limit) {
		const oldest = existing[0] ?? now;
		const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
		rateBuckets.set(key, existing);
		return { allowed: false, retryAfterSec };
	}

	existing.push(now);
	rateBuckets.set(key, existing);
	if (rateBuckets.size > 512) {
		for (const [k, list] of rateBuckets.entries()) {
			const fresh = list.filter((ts) => ts > windowStart);
			if (fresh.length === 0) {
				rateBuckets.delete(k);
			} else {
				rateBuckets.set(k, fresh);
			}
		}
	}
	return { allowed: true, retryAfterSec: 0 };
}

function isBlockedWebDavHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replaceAll(/^\[|\]$/g, "");
	if (
		host === "localhost" ||
		host === "0.0.0.0" ||
		host === "::1" ||
		host === "::" ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host.endsWith(".localhost")
	) {
		return true;
	}
	if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host)) {
		return true;
	}
	if (/^192\.168\./.test(host)) {
		return true;
	}
	const match172 = /^172\.(\d{1,3})\./.exec(host);
	if (match172) {
		const second = Number(match172[1]);
		if (second >= 16 && second <= 31) {
			return true;
		}
	}
	if (/^0\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) {
		return true;
	}
	// IPv6 loopback/link-local/ULA/mapped IPv4
	if (
		host.startsWith("fc") ||
		host.startsWith("fd") ||
		host.startsWith("fe80:") ||
		host.startsWith("::ffff:")
	) {
		return true;
	}
	return false;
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

interface GeminiAudioChunk {
	data: string;
	mimeType?: string;
}

interface ParsedWav {
	sampleRate: number;
	numChannels: number;
	bitsPerSample: number;
	pcm: Uint8Array;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
	let out = "";
	for (let i = 0; i < length && offset + i < bytes.length; i++) {
		out += String.fromCharCode(bytes[offset + i]);
	}
	return out;
}

function parseWavContainer(bytes: Uint8Array): ParsedWav | null {
	if (bytes.length < 44) {
		return null;
	}
	if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") {
		return null;
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 12;
	let sampleRate = 24_000;
	let numChannels = 1;
	let bitsPerSample = 16;
	let pcm: Uint8Array | null = null;

	while (offset + 8 <= bytes.length) {
		const chunkId = readAscii(bytes, offset, 4);
		const chunkSize = view.getUint32(offset + 4, true);
		const dataStart = offset + 8;
		const dataEnd = Math.min(bytes.length, dataStart + chunkSize);
		if (chunkId === "fmt " && chunkSize >= 16 && dataStart + 16 <= bytes.length) {
			numChannels = view.getUint16(dataStart + 2, true) || 1;
			sampleRate = view.getUint32(dataStart + 4, true) || 24_000;
			bitsPerSample = view.getUint16(dataStart + 14, true) || 16;
		} else if (chunkId === "data") {
			pcm = bytes.slice(dataStart, dataEnd);
			break;
		}
		offset = dataStart + chunkSize + (chunkSize % 2);
	}
	if (!pcm) {
		return null;
	}
	return { sampleRate, numChannels, bitsPerSample, pcm };
}

function wrapPcmAsWav(
	pcm: Uint8Array,
	sampleRate = 24_000,
	numChannels = 1,
	bitsPerSample = 16,
): Uint8Array {
	const blockAlign = (numChannels * bitsPerSample) / 8;
	const byteRate = sampleRate * blockAlign;
	const out = new Uint8Array(44 + pcm.length);
	const view = new DataView(out.buffer);
	const writeStr = (pos: number, value: string) => {
		for (let i = 0; i < value.length; i++) {
			out[pos + i] = value.charCodeAt(i);
		}
	};
	writeStr(0, "RIFF");
	view.setUint32(4, 36 + pcm.length, true);
	writeStr(8, "WAVE");
	writeStr(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, numChannels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, byteRate, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bitsPerSample, true);
	writeStr(36, "data");
	view.setUint32(40, pcm.length, true);
	out.set(pcm, 44);
	return out;
}

function concatUint8Arrays(parts: Array<Uint8Array>): Uint8Array {
	const total = parts.reduce((sum, item) => sum + item.length, 0);
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const item of parts) {
		merged.set(item, offset);
		offset += item.length;
	}
	return merged;
}

function parseSampleRateFromMime(mimeType: string): number {
	const match = /rate=(\d{4,6})/i.exec(mimeType);
	if (!match) {
		return 24_000;
	}
	const rate = Number(match[1]);
	return Number.isFinite(rate) && rate >= 8000 && rate <= 96_000 ? rate : 24_000;
}

function hasKnownAudioContainerHeader(bytes: Uint8Array): boolean {
	if (bytes.length < 4) {
		return false;
	}
	const tag = readAscii(bytes, 0, 4);
	if (tag === "RIFF" || tag === "OggS" || tag === "fLaC") {
		return true;
	}
	if (readAscii(bytes, 0, 3) === "ID3") {
		return true;
	}
	// MP3 frame sync (0xFF followed by 0xE0 mask)
	if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
		return true;
	}
	return false;
}

export function assembleGeminiAudio(chunks: Array<GeminiAudioChunk>): {
	bytes: Uint8Array;
	contentType: string;
} {
	const decoded: Array<{ bytes: Uint8Array; mimeType: string }> = [];
	for (const chunk of chunks) {
		if (!chunk.data) {
			continue;
		}
		decoded.push({
			bytes: base64ToUint8Array(chunk.data),
			mimeType: (chunk.mimeType || "audio/wav").toLowerCase(),
		});
	}
	if (decoded.length === 0) {
		return { bytes: new Uint8Array(0), contentType: "audio/wav" };
	}

	const firstMime = decoded[0].mimeType;
	const looksLikeRawPcm =
		firstMime.startsWith("audio/l16") ||
		firstMime.startsWith("audio/pcm") ||
		!hasKnownAudioContainerHeader(decoded[0].bytes);

	if (looksLikeRawPcm) {
		const pcm = concatUint8Arrays(decoded.map((item) => item.bytes));
		const sampleRate = parseSampleRateFromMime(firstMime);
		return {
			bytes: wrapPcmAsWav(pcm, sampleRate, 1, 16),
			contentType: "audio/wav",
		};
	}

	if (decoded.length === 1) {
		const normalizedType = firstMime.includes("wav") ? "audio/wav" : firstMime;
		return { bytes: decoded[0].bytes, contentType: normalizedType };
	}

	const wavParts = decoded.map((item) => parseWavContainer(item.bytes));
	if (wavParts.every((part) => part !== null)) {
		const firstWav = wavParts[0];
		const mergedPcm = concatUint8Arrays(wavParts.map((part) => part.pcm));
		return {
			bytes: wrapPcmAsWav(
				mergedPcm,
				firstWav.sampleRate,
				firstWav.numChannels,
				firstWav.bitsPerSample,
			),
			contentType: "audio/wav",
		};
	}

	return {
		bytes: concatUint8Arrays(decoded.map((item) => item.bytes)),
		contentType: firstMime.includes("wav") ? "audio/wav" : firstMime,
	};
}

async function handleFishSpeech(
	text: string,
	refId: string,
	speed: number,
	request: Request,
	body: SpeechPayload,
	corsHeaders: Record<string, string>,
): Promise<Response> {
	if (!/^[a-zA-Z0-9_-]{8,64}$/.test(refId)) {
		return jsonResponse({ error: "Invalid Fish Audio reference_id" }, corsHeaders, 400);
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
			corsHeaders,
			401,
		);
	}

	const configuredModel = (env.FISH_MODEL || "s2.1-pro-free").trim();
	const requestedModel = (body.fish_model || "").trim();
	const primaryModel =
		requestedModel && ALLOWED_FISH_FREE_MODELS.has(requestedModel)
			? requestedModel
			: configuredModel;
	const isFreeModel = primaryModel.endsWith("-free");
	const needsClientSpeed = Math.abs(speed - 1.0) > 0.01;

	const payloadObj: FishTtsRequestPayload = {
		text,
		reference_id: refId,
		format: "mp3",
		mp3_bitrate: 128,
	};
	if (!isFreeModel && needsClientSpeed) {
		payloadObj.prosody = { speed };
	}
	const payload = JSON.stringify(payloadObj);

	const modelsToTry = [primaryModel];
	if (isFreeModel) {
		const fallbackModel = primaryModel === "s3-pro-free" ? "s2.1-pro-free" : "s3-pro-free";
		modelsToTry.push(fallbackModel);
	}

	let lastStatus = 502;
	let lastDetail = "";
	let lastRetryAfter = "";

	for (const modelName of modelsToTry) {
		try {
			const upstream = await fetch("https://api.fish.audio/v1/tts", {
				method: "POST",
				headers: {
					Authorization: `Bearer ${apiKey}`,
					"Content-Type": "application/json",
					model: modelName,
				},
				body: payload,
				signal: AbortSignal.timeout(FISH_UPSTREAM_TIMEOUT_MS),
			});
			if (upstream.ok && upstream.body) {
				const respHeaders: Record<string, string> = {
					...corsHeaders,
					"Content-Type": "audio/mpeg",
					"Cache-Control": "public, max-age=86400",
					"X-Fish-Model": modelName,
				};
				if (isFreeModel && needsClientSpeed) {
					respHeaders["X-TTS-Client-Speed"] = "1";
				}
				return new Response(upstream.body, {
					status: 200,
					headers: respHeaders,
				});
			}

			lastStatus = upstream.status;
			lastRetryAfter = upstream.headers.get("Retry-After") || "";
			lastDetail = (await upstream.text()).slice(0, 300);
			console.error(
				JSON.stringify({
					message: "fish tts failed",
					status: lastStatus,
					model: modelName,
					refId,
					retryAfter: lastRetryAfter || undefined,
				}),
			);

			if (lastStatus === 400 || lastStatus === 401 || lastStatus === 402 || lastStatus === 403) {
				break;
			}
		} catch (error) {
			const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
			lastStatus = isTimeout ? 504 : 502;
			lastDetail = isTimeout
				? `Model ${modelName} timed out after ${FISH_UPSTREAM_TIMEOUT_MS}ms`
				: String(error).slice(0, 200);
			console.error(
				JSON.stringify({
					message: "fish tts exception",
					status: lastStatus,
					model: modelName,
					refId,
					timeout: isTimeout,
				}),
			);
		}
	}

	let errorMessage = `Fish Audio 合成失败 (HTTP ${lastStatus})`;
	if (lastStatus === 401 || lastStatus === 403) {
		errorMessage = "Fish Audio API Key 无效或缺少 TTS 权限";
	} else if (lastStatus === 402) {
		errorMessage = "Fish Audio 额度不足，请切换其他通道";
	} else if (lastStatus === 429) {
		errorMessage = lastRetryAfter
			? `Fish Audio 免费通道限流，请约 ${lastRetryAfter} 秒后重试`
			: "Fish Audio 免费通道限流，请稍后重试或切换 Gemini/晓晓";
	} else if (lastStatus === 504) {
		errorMessage = "Fish Audio 免费通道排队超时，可重试或切换 Gemini/晓晓";
	}

	return jsonResponse(
		{
			error: errorMessage,
			detail: lastDetail,
		},
		corsHeaders,
		lastStatus >= 500 && lastStatus !== 504 ? 502 : lastStatus,
	);
}

async function handleGeminiSpeech(
	text: string,
	voiceName: string,
	speed: number,
	request: Request,
	body: SpeechPayload,
	corsHeaders: Record<string, string>,
): Promise<Response> {
	if (!GEMINI_PREBUILT_VOICES.has(voiceName)) {
		return jsonResponse({ error: "Unsupported Gemini voice" }, corsHeaders, 400);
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
			corsHeaders,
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
		try {
			upstream = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
				method: "POST",
				headers: {
					"x-goog-api-key": apiKey,
					"Content-Type": "application/json",
				},
				body: upstreamPayload,
				signal: AbortSignal.timeout(GEMINI_TTS_TIMEOUT_MS),
			});
		} catch (error) {
			const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
			console.error(
				JSON.stringify({
					message: "gemini tts exception",
					voiceName,
					timeout: isTimeout,
				}),
			);
			if (attempt === 1) {
				return jsonResponse(
					{
						code: isTimeout ? "gemini_timeout" : "gemini_upstream_error",
						error: isTimeout
							? "Gemini TTS 响应超时，已自动切换备用音色"
							: "Gemini TTS 网络异常，已自动切换备用音色",
					},
					corsHeaders,
					isTimeout ? 504 : 502,
				);
			}
			continue;
		}
		if (upstream.ok || upstream.status < 500) {
			break;
		}
	}

	if (!upstream || !upstream.ok) {
		const status = upstream?.status ?? 502;
		const detail = upstream ? (await upstream.text()).slice(0, 400) : "Upstream failed";
		console.error(
			JSON.stringify({
				message: "gemini tts failed",
				status,
				voiceName,
				detail: detail.slice(0, 180),
			}),
		);
		if (status === 400 && /location is not supported/i.test(detail)) {
			return jsonResponse(
				{
					code: "gemini_location_blocked",
					error: "Gemini 音色节点地区受限，已自动切换备用真人音色",
					detail,
				},
				corsHeaders,
				400,
			);
		}
		if (status === 429) {
			const isDailyQuota = /per day|free tier|daily quota|rpd/i.test(detail);
			return jsonResponse(
				{
					code: isDailyQuota ? "gemini_daily_quota" : "gemini_rate_limited",
					error: isDailyQuota
						? "Gemini 免费额度已用完（10次/日），已自动切换备用真人音色"
						: "Gemini TTS 请求过于频繁，请稍后重试",
					detail,
				},
				corsHeaders,
				429,
			);
		}
		return jsonResponse(
			{
				code: "gemini_upstream_error",
				error: `Gemini TTS 合成失败 (HTTP ${status})`,
				detail,
			},
			corsHeaders,
			status >= 500 ? 502 : status,
		);
	}

	const result = await upstream.json<GeminiInteractionResponse>();
	const chunks: Array<GeminiAudioChunk> = [];
	for (const step of result.steps ?? []) {
		if (step.type !== "model_output") {
			continue;
		}
		for (const item of step.content ?? []) {
			if (item.type === "audio" && item.data) {
				chunks.push({
					data: item.data,
					mimeType: item.mime_type,
				});
			}
		}
	}

	if (chunks.length === 0) {
		return jsonResponse({ error: "Gemini TTS returned empty audio" }, corsHeaders, 502);
	}

	const assembled = assembleGeminiAudio(chunks);
	if (assembled.bytes.length === 0) {
		return jsonResponse({ error: "Gemini TTS returned empty audio" }, corsHeaders, 502);
	}

	return new Response(assembled.bytes, {
		status: 200,
		headers: {
			...corsHeaders,
			"Content-Type": assembled.contentType,
			"Cache-Control": "public, max-age=86400",
		},
	});
}

async function handleAiAssist(
	request: Request,
	corsHeaders: Record<string, string>,
): Promise<Response> {
	let body: AiAssistPayload;
	try {
		body = await request.json<AiAssistPayload>();
	} catch {
		return jsonResponse({ error: "Invalid JSON" }, corsHeaders, 400);
	}

	const mode = body.mode;
	if (mode !== "summary" && mode !== "recap" && mode !== "define") {
		return jsonResponse(
			{ error: "Invalid mode; expected summary, recap, or define" },
			corsHeaders,
			400,
		);
	}

	const rawText = (body.text || "").trim();
	if (!rawText) {
		return jsonResponse({ error: "Missing text" }, corsHeaders, 400);
	}
	const text = rawText.slice(0, mode === "define" ? 500 : 10_000);
	const context = (body.context || "").trim().slice(0, 1500);
	const bookTitle = (body.bookTitle || "").trim().slice(0, 120);
	const chapterTitle = (body.chapterTitle || "").trim().slice(0, 120);

	const apiKey = (
		request.headers.get("X-Gemini-Api-Key") ||
		body.gemini_api_key ||
		env.GEMINI_API_KEY ||
		""
	).trim();
	if (!apiKey) {
		return jsonResponse(
			{ error: "missing_gemini_key", message: "使用 AI 伴读需要配置 Gemini API Key" },
			corsHeaders,
			401,
		);
	}

	let prompt: string;
	if (mode === "summary") {
		prompt = `请用简洁自然的中文总结以下章节的核心内容（3-5条要点，不要编造原文未提及的细节）。书名：${bookTitle || "未知"}；章节：${chapterTitle || "当前章节"}。\n\n正文：\n${text}`;
	} else if (mode === "recap") {
		prompt = `请用简洁自然的中文做一段「前情回顾」（120字以内），帮助读者快速接回刚才听到的进度与人物关系。书名：${bookTitle || "未知"}；章节：${chapterTitle || "当前章节"}。\n\n已读内容：\n${text}`;
	} else {
		prompt = `请结合语境用简洁中文解释下面选中的词句含义（100字以内；若为英文则附带中文释义与音标/词性建议）。书名：${bookTitle || "未知"}。\n\n选中内容：${text}${context ? `\n\n所在语境：${context}` : ""}`;
	}

	const primaryModel = (env.GEMINI_TEXT_MODEL || "gemini-3.5-flash-lite").trim();
	const models = [primaryModel, "gemini-3.1-flash-lite"].filter(
		(m, i, arr) => Boolean(m) && arr.indexOf(m) === i,
	);

	let lastStatus = 502;
	let lastDetail = "";

	for (const model of models) {
		try {
			const upstream = await fetch("https://generativelanguage.googleapis.com/v1/interactions", {
				method: "POST",
				headers: {
					"x-goog-api-key": apiKey,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					model,
					input: prompt,
					store: false,
				}),
				signal: AbortSignal.timeout(AI_UPSTREAM_TIMEOUT_MS),
			});

			if (upstream.ok) {
				const data = await upstream.json<GeminiInteractionResponse>();
				const texts: Array<string> = [];
				for (const step of data.steps ?? []) {
					if (step.type !== "model_output") {
						continue;
					}
					for (const item of step.content ?? []) {
						if (item.type === "text" && item.text) {
							texts.push(item.text);
						}
					}
				}
				const output = texts.join("\n").trim();
				if (output) {
					return jsonResponse({ ok: true, result: output, model }, corsHeaders, 200);
				}
				lastStatus = 502;
				lastDetail = "Gemini returned empty text";
				continue;
			}

			lastStatus = upstream.status;
			lastDetail = (await upstream.text()).slice(0, 300);
			console.error(
				JSON.stringify({
					message: "ai assist failed",
					status: lastStatus,
					model,
					detail: lastDetail.slice(0, 180),
				}),
			);
			if (lastStatus !== 429 && lastStatus < 500) {
				break;
			}
		} catch (error) {
			const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
			lastStatus = isTimeout ? 504 : 502;
			lastDetail = isTimeout ? "AI assist timed out" : String(error).slice(0, 200);
		}
	}

	let errorMessage = `AI 伴读请求失败 (HTTP ${lastStatus})`;
	if (lastStatus === 429) {
		errorMessage = "AI 伴读请求过于频繁，请稍后重试";
	} else if (lastStatus === 400 && /location is not supported/i.test(lastDetail)) {
		errorMessage = "AI 伴读节点地区受限，请稍后重试";
	} else if (lastStatus === 400 && /API_KEY_INVALID|API key not valid/i.test(lastDetail)) {
		errorMessage = "Gemini API Key 无效，请在设置中检查或清空自定义 Key 后使用内置通道";
	}

	return jsonResponse(
		{
			error: errorMessage,
			detail: lastDetail,
		},
		corsHeaders,
		lastStatus >= 500 && lastStatus !== 504 ? 502 : lastStatus,
	);
}

async function handleWebDavProxy(
	request: Request,
	corsHeaders: Record<string, string>,
): Promise<Response> {
	const rawTarget = (request.headers.get("X-WebDAV-Target") || "").trim();
	const method = (request.headers.get("X-WebDAV-Method") || "GET").trim().toUpperCase();
	if (!rawTarget) {
		return jsonResponse({ error: "Missing X-WebDAV-Target header" }, corsHeaders, 400);
	}
	if (!ALLOWED_WEBDAV_METHODS.has(method)) {
		return jsonResponse({ error: `Unsupported WebDAV method: ${method}` }, corsHeaders, 400);
	}

	let targetUrl: URL;
	try {
		targetUrl = new URL(rawTarget);
	} catch {
		return jsonResponse({ error: "Invalid WebDAV target URL" }, corsHeaders, 400);
	}

	if (targetUrl.protocol !== "https:") {
		return jsonResponse({ error: "WebDAV target must use https://" }, corsHeaders, 400);
	}
	if (isBlockedWebDavHost(targetUrl.hostname)) {
		return jsonResponse({ error: "Blocked private or local WebDAV host" }, corsHeaders, 403);
	}

	const forwardHeaders = new Headers();
	const auth = request.headers.get("Authorization");
	if (auth) {
		forwardHeaders.set("Authorization", auth);
	}
	const contentType = request.headers.get("Content-Type");
	if (contentType && method === "PUT") {
		forwardHeaders.set("Content-Type", contentType);
	}
	const depth = request.headers.get("Depth");
	if (depth && method === "PROPFIND") {
		forwardHeaders.set("Depth", depth);
	}

	let bodyBuf: ArrayBuffer | undefined;
	if (method === "PUT" || method === "PROPFIND") {
		const rawBody = await request.arrayBuffer();
		if (rawBody.byteLength > MAX_WEBDAV_BYTES) {
			return jsonResponse({ error: "WebDAV payload exceeds 15 MB limit" }, corsHeaders, 413);
		}
		if (rawBody.byteLength > 0) {
			bodyBuf = rawBody;
		}
	}

	try {
		const upstream = await fetch(targetUrl.toString(), {
			method,
			headers: forwardHeaders,
			body: bodyBuf,
			redirect: "manual",
			signal: AbortSignal.timeout(25_000),
		});
		const respHeaders = new Headers(corsHeaders);
		const upstreamType = upstream.headers.get("Content-Type");
		if (upstreamType) {
			respHeaders.set("Content-Type", upstreamType);
		}
		const etag = upstream.headers.get("ETag");
		if (etag) {
			respHeaders.set("ETag", etag);
		}
		return new Response(upstream.body, {
			status: upstream.status,
			headers: respHeaders,
		});
	} catch (error) {
		console.error(JSON.stringify({ message: "webdav proxy error", error: String(error) }));
		return jsonResponse({ error: "WebDAV 上游请求失败，请检查地址与账号权限" }, corsHeaders, 502);
	}
}

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const origin = request.headers.get("Origin");
		const corsHeaders = buildCorsHeaders(request);

		if (origin && !isOriginAllowed(origin)) {
			return jsonResponse({ error: "Origin not allowed" }, corsHeaders, 403);
		}

		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: corsHeaders });
		}

		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
			return jsonResponse(
				{
					ok: true,
					service: "moyun-tts-cf-proxy",
					fishConfigured: Boolean(env.FISH_API_KEY),
					geminiConfigured: Boolean(env.GEMINI_API_KEY),
					tokenRequired: Boolean(getConfiguredAppToken()),
				},
				corsHeaders,
			);
		}

		if (request.method === "POST" && url.pathname.startsWith("/v1/")) {
			if (!checkAppToken(request)) {
				return jsonResponse(
					{ error: "invalid_app_token", message: "访问口令无效或未填写" },
					corsHeaders,
					401,
				);
			}
		}

		if (request.method === "POST" && url.pathname === "/v1/webdav") {
			const rate = checkRateLimit(request, "webdav", WEBDAV_RATE_LIMIT);
			if (!rate.allowed) {
				return jsonResponse({ error: "请求过于频繁，请稍后重试" }, corsHeaders, 429, {
					"Retry-After": String(rate.retryAfterSec),
				});
			}
			return handleWebDavProxy(request, corsHeaders);
		}

		if (request.method === "POST" && url.pathname === "/v1/ai/assist") {
			const rate = checkRateLimit(request, "ai", AI_RATE_LIMIT);
			if (!rate.allowed) {
				return jsonResponse({ error: "AI 伴读请求过于频繁，请稍后重试" }, corsHeaders, 429, {
					"Retry-After": String(rate.retryAfterSec),
				});
			}
			return handleAiAssist(request, corsHeaders);
		}

		if (request.method === "POST" && url.pathname === "/v1/audio/speech") {
			const rate = checkRateLimit(request, "tts", TTS_RATE_LIMIT);
			if (!rate.allowed) {
				return jsonResponse({ error: "TTS 请求过于频繁，请稍后重试" }, corsHeaders, 429, {
					"Retry-After": String(rate.retryAfterSec),
				});
			}

			let body: SpeechPayload;
			try {
				body = await request.json<SpeechPayload>();
			} catch {
				return jsonResponse({ error: "Invalid JSON" }, corsHeaders, 400);
			}

			const rawText = (body.input || body.text || "").trim();
			if (!rawText) {
				return jsonResponse({ error: "Missing text" }, corsHeaders, 400);
			}
			const text = rawText.length > MAX_TTS_CHARS ? rawText.slice(0, MAX_TTS_CHARS) : rawText;
			const voice = (body.voice || "").trim();
			const speed = clampSpeed(body.speed);

			if (voice.startsWith("fish:")) {
				return handleFishSpeech(text, voice.slice(5).trim(), speed, request, body, corsHeaders);
			}
			if (voice.startsWith("gemini:")) {
				return handleGeminiSpeech(text, voice.slice(7).trim(), speed, request, body, corsHeaders);
			}

			return jsonResponse(
				{ error: "Unsupported voice prefix; expected fish: or gemini:" },
				corsHeaders,
				400,
			);
		}

		return jsonResponse({ error: "Not Found" }, corsHeaders, 404);
	},
} satisfies ExportedHandler;
