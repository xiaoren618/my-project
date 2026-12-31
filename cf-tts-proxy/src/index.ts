import { env } from "cloudflare:workers";

const DEFAULT_ALLOWED_ORIGINS = [
	"https://xiaoren618.github.io",
	"https://moyun-audio.sy169856982.workers.dev",
	"https://localhost",
	"capacitor://localhost",
];

const ALLOWED_FISH_FREE_MODELS = new Set(["s3-pro-free", "s2.1-pro-free"]);
const ALLOWED_WEBDAV_METHODS = new Set(["GET", "PUT", "PROPFIND", "MKCOL", "HEAD"]);
const FISH_UPSTREAM_TIMEOUT_MS = 45_000;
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
	| { error: string; message?: string; detail?: string }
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
			corsHeaders,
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
		return jsonResponse({ error: "Gemini TTS returned empty audio" }, corsHeaders, 502);
	}

	return new Response(base64ToUint8Array(audioB64), {
		status: 200,
		headers: {
			...corsHeaders,
			"Content-Type": mimeType,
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
			console.error(JSON.stringify({ message: "ai assist failed", status: lastStatus, model }));
			if (lastStatus !== 429 && lastStatus < 500) {
				break;
			}
		} catch (error) {
			const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
			lastStatus = isTimeout ? 504 : 502;
			lastDetail = isTimeout ? "AI assist timed out" : String(error).slice(0, 200);
		}
	}

	return jsonResponse(
		{
			error:
				lastStatus === 429
					? "AI 伴读请求过于频繁，请稍后重试"
					: `AI 伴读请求失败 (HTTP ${lastStatus})`,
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
